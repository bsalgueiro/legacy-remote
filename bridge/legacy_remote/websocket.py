"""A small RFC 6455 WebSocket implementation on asyncio streams (standard library only).

Only what the surface needs: text messages, ping/pong and close. RFC 6455 is the
version used by Safari since iOS 6, Android 4.4 and IE10.

Anything a client sends that breaks the protocol (unmasked or oversized frames,
bad fragmentation, invalid UTF-8...) raises ConnectionClosed, which only ends
that one connection.
"""

import asyncio
import base64
import binascii
import hashlib
import struct

_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_MESSAGE = 64 * 1024
MAX_FRAGMENTS = 1024    # frames in one message: empty ones don't count towards its size
EXTRA_FRAMES = 50       # pings and fragments read in a row before a short pause...
EXTRA_PAUSE = 0.01      # ...so that a flood of them leaves time for the other pages
SEND_TIMEOUT = 2.0      # a client that stops reading is dropped after this long

OP_CONT, OP_TEXT, OP_BINARY, OP_CLOSE, OP_PING, OP_PONG = 0x0, 0x1, 0x2, 0x8, 0x9, 0xA

CLOSE_NORMAL = 1000
CLOSE_PROTOCOL_ERROR = 1002
CLOSE_UNSUPPORTED = 1003
CLOSE_BAD_DATA = 1007
CLOSE_TOO_BIG = 1009
CLOSE_NOT_PAIRED = 4001    # private code: the page should ask for the pairing code


class ConnectionClosed(Exception):
    pass


class ProtocolError(ConnectionClosed):
    def __init__(self, message, code=CLOSE_PROTOCOL_ERROR):
        ConnectionClosed.__init__(self, message)
        self.code = code


def valid_key(client_key):
    """Sec-WebSocket-Key must be 16 random bytes in base64."""
    if not client_key or len(client_key) != 24:
        return False
    try:
        return len(base64.b64decode(client_key.encode("ascii"), validate=True)) == 16
    except (ValueError, binascii.Error, UnicodeEncodeError):
        return False


def accept_key(client_key):
    digest = hashlib.sha1((client_key.strip() + _GUID).encode("ascii")).digest()
    return base64.b64encode(digest).decode("ascii")


def handshake_response(client_key):
    return ("HTTP/1.1 101 Switching Protocols\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            "Sec-WebSocket-Accept: %s\r\n\r\n" % accept_key(client_key)).encode("ascii")


def encode_frame(opcode, payload):
    """Server frames are never masked."""
    header = bytearray([0x80 | opcode])
    length = len(payload)
    if length < 126:
        header.append(length)
    elif length < 65536:
        header.append(126)
        header += struct.pack(">H", length)
    else:
        header.append(127)
        header += struct.pack(">Q", length)
    return bytes(header) + payload


def _unmask(data, mask):
    """XOR with the 4-byte mask, done on one big integer (fast even for 64 KB)."""
    n = len(data)
    if not n:
        return b""
    key = (mask * (n // 4 + 1))[:n]
    return (int.from_bytes(data, "big") ^ int.from_bytes(key, "big")).to_bytes(n, "big")


class WebSocket(object):
    def __init__(self, reader, writer, max_message=MAX_MESSAGE):
        self._reader = reader
        self._writer = writer
        self._write_lock = asyncio.Lock()
        self.max_message = max_message
        self.closed = False

    async def _read_frame(self):
        try:
            head = await self._reader.readexactly(2)
            fin = bool(head[0] & 0x80)
            if head[0] & 0x70:
                raise ProtocolError("reserved bits set")
            opcode = head[0] & 0x0F
            masked = bool(head[1] & 0x80)
            length = head[1] & 0x7F
            if not masked:
                raise ProtocolError("client frames must be masked")
            if opcode >= 0x8:
                if length > 125 or not fin:
                    raise ProtocolError("bad control frame")
            elif opcode not in (OP_CONT, OP_TEXT, OP_BINARY):
                raise ProtocolError("unknown opcode %d" % opcode)
            if length == 126:
                length = struct.unpack(">H", await self._reader.readexactly(2))[0]
            elif length == 127:
                length = struct.unpack(">Q", await self._reader.readexactly(8))[0]
            if length > self.max_message:
                raise ProtocolError("message too large", CLOSE_TOO_BIG)
            mask = await self._reader.readexactly(4)
            payload = await self._reader.readexactly(length) if length else b""
        except (asyncio.IncompleteReadError, ConnectionError, OSError):
            raise ConnectionClosed("connection lost")
        return fin, opcode, _unmask(payload, mask)

    async def receive(self):
        """Return the next text message, handling control frames; raises ConnectionClosed."""
        parts = []
        size = 0
        kind = None
        frames = 0
        while True:
            frames += 1
            if frames % EXTRA_FRAMES == 0:
                await asyncio.sleep(EXTRA_PAUSE)
            try:
                fin, opcode, payload = await self._read_frame()
            except ProtocolError as exc:
                self.close(exc.code)
                raise
            if opcode == OP_CLOSE:
                self.close()
                raise ConnectionClosed("closed by client")
            if opcode == OP_PING:
                await self._send(OP_PONG, payload)
                continue
            if opcode == OP_PONG:
                continue
            if opcode == OP_CONT:
                if kind is None:
                    self.close(CLOSE_PROTOCOL_ERROR)
                    raise ProtocolError("continuation without a first frame")
            else:
                if kind is not None:
                    self.close(CLOSE_PROTOCOL_ERROR)
                    raise ProtocolError("new message inside a fragmented one")
                kind = opcode
            parts.append(payload)
            size += len(payload)
            if size > self.max_message or len(parts) > MAX_FRAGMENTS:
                self.close(CLOSE_TOO_BIG)
                raise ProtocolError("message too large", CLOSE_TOO_BIG)
            if not fin:
                continue
            if kind == OP_BINARY:
                self.close(CLOSE_UNSUPPORTED)
                raise ProtocolError("binary messages are not used", CLOSE_UNSUPPORTED)
            try:
                return b"".join(parts).decode("utf-8")
            except UnicodeDecodeError:
                self.close(CLOSE_BAD_DATA)
                raise ProtocolError("invalid UTF-8", CLOSE_BAD_DATA)

    async def _send(self, opcode, payload):
        if self.closed:
            raise ConnectionClosed("already closed")
        async with self._write_lock:
            try:
                self._writer.write(encode_frame(opcode, payload))
                await asyncio.wait_for(self._writer.drain(), SEND_TIMEOUT)
            except (ConnectionError, OSError, RuntimeError, asyncio.TimeoutError):
                self.close()
                raise ConnectionClosed("connection lost")

    async def send_text(self, text):
        await self._send(OP_TEXT, text.encode("utf-8"))

    def close(self, code=CLOSE_NORMAL, reason=""):
        """Send a close frame if possible and drop the connection. Never waits, never raises."""
        if self.closed:
            return
        self.closed = True
        try:
            transport = self._writer.transport
            if transport.get_write_buffer_size() > 0:
                transport.abort()          # the client isn't reading: don't wait for it
                return
            self._writer.write(encode_frame(OP_CLOSE, struct.pack(">H", code) +
                                            reason.encode("utf-8")[:120]))
            self._writer.close()
        except Exception:
            try:
                self._writer.transport.abort()
            except Exception:
                pass
