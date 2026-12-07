"""A small RFC 6455 WebSocket implementation on asyncio streams (standard library only).

Only what the surface needs: text messages, ping/pong and close. RFC 6455 is the
version used by Safari since iOS 6, Android 4.4 and IE10.
"""

import asyncio
import base64
import hashlib
import struct

_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
MAX_MESSAGE = 64 * 1024

OP_CONT, OP_TEXT, OP_BINARY, OP_CLOSE, OP_PING, OP_PONG = 0x0, 0x1, 0x2, 0x8, 0x9, 0xA


class ConnectionClosed(Exception):
    pass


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
    out = bytearray(data)
    for i in range(len(out)):
        out[i] ^= mask[i & 3]
    return bytes(out)


class WebSocket(object):
    def __init__(self, reader, writer):
        self._reader = reader
        self._writer = writer
        self._write_lock = asyncio.Lock()
        self.closed = False

    async def _read_frame(self):
        try:
            head = await self._reader.readexactly(2)
            fin = bool(head[0] & 0x80)
            opcode = head[0] & 0x0F
            masked = bool(head[1] & 0x80)
            length = head[1] & 0x7F
            if length == 126:
                length = struct.unpack(">H", await self._reader.readexactly(2))[0]
            elif length == 127:
                length = struct.unpack(">Q", await self._reader.readexactly(8))[0]
            if length > MAX_MESSAGE:
                raise ConnectionClosed("message too large")
            mask = await self._reader.readexactly(4) if masked else None
            payload = await self._reader.readexactly(length) if length else b""
        except (asyncio.IncompleteReadError, ConnectionError):
            raise ConnectionClosed("connection lost")
        if mask:
            payload = _unmask(payload, mask)
        return fin, opcode, payload

    async def receive(self):
        """Return the next text message, handling control frames; raises ConnectionClosed."""
        parts = []
        while True:
            fin, opcode, payload = await self._read_frame()
            if opcode == OP_CLOSE:
                await self.close()
                raise ConnectionClosed("closed by client")
            if opcode == OP_PING:
                await self._send(OP_PONG, payload)
                continue
            if opcode == OP_PONG:
                continue
            if opcode in (OP_TEXT, OP_BINARY, OP_CONT):
                parts.append(payload)
                if sum(len(p) for p in parts) > MAX_MESSAGE:
                    raise ConnectionClosed("message too large")
                if fin:
                    return b"".join(parts).decode("utf-8", "replace")

    async def _send(self, opcode, payload):
        if self.closed:
            raise ConnectionClosed("already closed")
        async with self._write_lock:
            try:
                self._writer.write(encode_frame(opcode, payload))
                await self._writer.drain()
            except (ConnectionError, RuntimeError):
                self.closed = True
                raise ConnectionClosed("connection lost")

    async def send_text(self, text):
        await self._send(OP_TEXT, text.encode("utf-8"))

    async def close(self):
        if self.closed:
            return
        try:
            await self._send(OP_CLOSE, b"")
        except ConnectionClosed:
            pass
        self.closed = True
        try:
            self._writer.close()
        except Exception:
            pass
