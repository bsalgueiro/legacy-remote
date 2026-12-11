"""Garbage in, bridge keeps serving: malformed HTTP, WebSocket frames and JSON.

Each test feeds something broken (or hostile) and then checks that a normal page
can still connect and talk to Logic, and that nothing reached the MIDI port.
"""

import asyncio
import base64
import json
import os
import struct
import unittest

from legacy_remote import server as server_module
from legacy_remote.server import Bridge

from .test_bridge import FakePort, FakePage

WEB = os.path.join(os.path.dirname(__file__), "..", "..", "web")


def ws_request(key=None, extra=""):
    key = key or base64.b64encode(os.urandom(16)).decode()
    return ("GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            "Sec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n%s\r\n" % (key, extra)).encode()


def frame(opcode, payload, fin=True, masked=True, rsv=0, length=None):
    first = (0x80 if fin else 0) | rsv | opcode
    n = len(payload) if length is None else length
    if n < 126:
        head = bytes([first, (0x80 if masked else 0) | n])
    elif n < 65536:
        head = bytes([first, (0x80 if masked else 0) | 126]) + struct.pack(">H", n)
    else:
        head = bytes([first, (0x80 if masked else 0) | 127]) + struct.pack(">Q", n)
    if not masked:
        return head + payload
    mask = os.urandom(4)
    return head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload))


class GarbageTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.logs = []
        self.bridge = Bridge(WEB, FakePort, log=self.logs.append)
        self.server = await self.bridge.start("127.0.0.1", 0)
        self.port = self.server.sockets[0].getsockname()[1]
        self.bridge.port.sent.clear()

    async def asyncTearDown(self):
        self.server.close()
        await self.server.wait_closed()
        self.bridge.close()

    async def raw(self, data, read=True):
        """Send raw bytes on a new connection; return what the bridge answers."""
        reader, writer = await asyncio.open_connection("127.0.0.1", self.port)
        writer.write(data)
        await writer.drain()
        if not read:
            return reader, writer
        try:
            return await asyncio.wait_for(reader.read(), 3)
        finally:
            writer.close()

    async def ws(self):
        """A connected raw WebSocket (after the state message)."""
        reader, writer = await self.raw(ws_request(), read=False)
        head = await reader.readuntil(b"\r\n\r\n")
        self.assertTrue(head.startswith(b"HTTP/1.1 101"), head)
        head = await reader.readexactly(2)     # the state message: skip it
        length = head[1] & 0x7F
        if length == 126:
            length = struct.unpack(">H", await reader.readexactly(2))[0]
        await reader.readexactly(length)
        return reader, writer

    async def assert_still_serving(self):
        page = FakePage()
        await page.connect(self.port)
        hello = (await asyncio.wait_for(page.receive(), 2))[0]
        self.assertEqual(hello["t"], "state")
        self.bridge.port.sent.clear()
        page.send({"t": "btn", "name": "play", "down": True})
        page.send({"t": "ping", "id": 1})
        reply = await asyncio.wait_for(page.receive(), 2)
        while {"t": "pong", "id": 1} not in reply:
            reply = await asyncio.wait_for(page.receive(), 2)
        self.assertIn([0x90, 0x5E, 0x7F], self.bridge.port.sent)
        page.close()
        await asyncio.sleep(0.05)

    # ----- HTTP -----

    async def test_malformed_http(self):
        for data in [b"\x00\xff\xfe garbage\r\n\r\n", b"GET\r\n\r\n", b"GET / FTP/1.0\r\n\r\n",
                     b"GET nothing HTTP/1.1\r\n\r\n", b"GET / HTTP/1.1\r\nno colon\r\n\r\n",
                     b"G\xc3\xa9T / HTTP/1.1\r\n\r\n", b"\r\n\r\n",
                     b"GET /?" + b"a=1&" * 500 + b" HTTP/1.1\r\n\r\n"]:
            answer = await self.raw(data)
            self.assertTrue(answer == b"" or answer.startswith(b"HTTP/1.1 4"), (data, answer))
        await self.assert_still_serving()

    async def test_huge_headers_and_too_many(self):
        answer = await self.raw(b"GET / HTTP/1.1\r\nX: " + b"a" * 100000 + b"\r\n\r\n")
        self.assertTrue(answer == b"" or answer.startswith(b"HTTP/1.1 431"), answer[:40])
        answer = await self.raw(b"GET / HTTP/1.1\r\n" + b"X: 1\r\n" * 200 + b"\r\n")
        self.assertTrue(answer.startswith(b"HTTP/1.1 400"), answer[:40])
        await self.assert_still_serving()

    async def test_slow_and_partial_requests_time_out(self):
        timeout = server_module.REQUEST_TIMEOUT
        server_module.REQUEST_TIMEOUT = 0.2
        try:
            conns = [await self.raw(b"GET / HTTP/1.1\r\nHost:", read=False) for _ in range(5)]
            await self.assert_still_serving()
            for reader, writer in conns:
                self.assertEqual(await asyncio.wait_for(reader.read(), 2), b"")
                writer.close()
        finally:
            server_module.REQUEST_TIMEOUT = timeout

    async def test_one_device_cannot_take_every_connection(self):
        limit = server_module.MAX_PER_ADDRESS
        pages = []
        for _ in range(3):                  # open pages don't count
            pages.append(FakePage())
            await pages[-1].connect(self.port)
            await pages[-1].receive()
        idle = [await self.raw(b"", read=False) for _ in range(limit)]
        await asyncio.sleep(0.05)
        for _ in range(10):
            try:
                self.assertEqual(await self.raw(b"GET / HTTP/1.1\r\n\r\n"), b"")
            except ConnectionError:
                pass                        # refused before it could ask
        self.assertEqual(self.bridge._connections, limit + 3)
        self.assertEqual(len([m for m in self.logs if "Too many connections from" in m]), 1)
        # Another device still gets in: this one, at its other address.
        try:
            other = await asyncio.start_server(self.bridge._handle, "::1", 0)
        except OSError:
            other = None                    # no IPv6 here
        if other:
            reader, writer = await asyncio.open_connection("::1", other.sockets[0].getsockname()[1])
            writer.write(b"GET / HTTP/1.1\r\n\r\n")
            self.assertTrue((await asyncio.wait_for(reader.read(), 2)).startswith(b"HTTP/1.1 200"))
            writer.close()
            other.close()
        # The open pages carry on, and the device can come back once it lets go.
        pages[0].send({"t": "ping", "id": 1})
        self.assertIn({"t": "pong", "id": 1}, await asyncio.wait_for(pages[0].receive(), 2))
        for reader, writer in idle:
            writer.close()
        for page in pages:
            page.close()
        await asyncio.sleep(0.1)
        await self.assert_still_serving()
        self.assertEqual(self.bridge._addresses, {})

    async def test_clients_vanishing_mid_request(self):
        for data in [b"GET / HT", ws_request()[:30], b"POST /pair HTTP/1.1\r\n"]:
            reader, writer = await self.raw(data, read=False)
            writer.close()
        await asyncio.sleep(0.05)
        await self.assert_still_serving()
        self.assertEqual(self.bridge._connections, 0)

    async def test_path_traversal(self):
        for path in ["/../bridge/legacy_remote/server.py", "/%2e%2e/bridge/legacy_remote/server.py",
                     "/..%2fbridge%2flegacy_remote%2fserver.py", "/./../README.md",
                     "/%2e%2e%2f%2e%2e%2fetc/passwd", "/..\\README.md", "/index.html%00.png",
                     "//etc/passwd", "/%c0%ae%c0%ae/README.md", "/" + "a/" * 2000]:
            answer = await self.raw(("GET %s HTTP/1.1\r\nHost: x\r\n\r\n" % path).encode())
            self.assertTrue(answer.startswith(b"HTTP/1.1 4") or answer == b"", (path, answer[:30]))
            self.assertNotIn(b"import", answer)
            self.assertNotIn(b"root:", answer)
        answer = await self.raw(b"GET /style.css HTTP/1.1\r\nHost: x\r\n\r\n")
        self.assertTrue(answer.startswith(b"HTTP/1.1 200"))
        self.assertIn(b"X-Content-Type-Options: nosniff", answer)

    async def test_other_methods(self):
        answer = await self.raw(b"DELETE / HTTP/1.1\r\n\r\n")
        self.assertTrue(answer.startswith(b"HTTP/1.1 405"))
        answer = await self.raw(b"HEAD / HTTP/1.1\r\n\r\n")
        self.assertTrue(answer.startswith(b"HTTP/1.1 200"))
        self.assertTrue(answer.endswith(b"\r\n\r\n"))

    # ----- WebSocket handshake and frames -----

    async def test_bad_handshakes(self):
        for data in [ws_request(key="é" * 24), ws_request(key="short"),
                     b"GET /ws HTTP/1.1\r\nUpgrade: websocket\r\n\r\n",
                     ws_request(extra="Origin: http://evil.example\r\n"),
                     ws_request(extra="Origin: null\r\n")]:
            answer = await self.raw(data)
            self.assertTrue(answer.startswith(b"HTTP/1.1 4"), (data, answer[:40]))
        self.assertTrue(any("another site" in m for m in self.logs))
        # The page's own origin is fine
        answer, writer = await self.raw(ws_request(extra="Origin: http://x\r\n"), read=False)
        self.assertTrue((await answer.readuntil(b"\r\n\r\n")).startswith(b"HTTP/1.1 101"))
        writer.close()
        await self.assert_still_serving()

    async def test_bad_frames_close_only_that_client(self):
        watcher = FakePage()
        await watcher.connect(self.port)
        await watcher.receive()
        bad_frames = [
            frame(0x1, b'{"t":"ping"}', masked=False),             # unmasked
            frame(0x1, b"", length=2 ** 62),                       # absurd length
            frame(0x1, b"", length=server_module.WebSocket(None, None).max_message + 1),
            frame(0x0, b"continuation without start"),
            frame(0x1, b"part", fin=False) + frame(0x1, b"again"),  # new message mid-fragment
            frame(0x9, b"x" * 126),                                # control frame too long
            frame(0x9, b"ping", fin=False),                        # fragmented control frame
            frame(0x2, b"\x00\x01"),                               # binary
            frame(0x1, b"\xff\xfe\xc3("),                          # invalid UTF-8
            frame(0x1, b"{}", rsv=0x40),                           # reserved bit
            frame(0x5, b""),                                       # unknown opcode
        ]
        for data in bad_frames:
            reader, writer = await self.ws()
            writer.write(data)
            rest = await asyncio.wait_for(reader.read(), 3)        # the bridge hangs up
            if rest:
                self.assertEqual(rest[0] & 0x0F, 0x8)              # with a close frame
            writer.close()
        # Many fragments adding up to too much
        reader, writer = await self.ws()
        for _ in range(20):
            writer.write(frame(0x1 if _ == 0 else 0x0, b"[" * 4000, fin=False))
        await asyncio.wait_for(reader.read(), 3)
        writer.close()
        # The other page never noticed
        self.bridge.handle_midi([0x90, 0x5E, 0x7F])
        events = await asyncio.wait_for(watcher.receive(), 2)
        self.assertIn({"t": "led", "name": "play", "ch": None, "v": 1, "u": 0}, events)
        watcher.close()
        self.assertEqual(self.bridge.port.sent, [])
        await self.assert_still_serving()

    async def test_endless_empty_fragments(self):
        reader, writer = await self.ws()
        writer.write(frame(0x1, b"", fin=False) + frame(0x0, b"", fin=False) * 3000)
        rest = await asyncio.wait_for(reader.read(), 5)
        self.assertIn(struct.pack(">H", 1009), rest)               # closed: too big
        writer.close()
        await self.assert_still_serving()

    async def test_ping_flood_leaves_time_for_the_others(self):
        reader, writer = await self.ws()
        writer.write(frame(0x9, b"") * 20000)
        start = asyncio.get_running_loop().time()
        await self.assert_still_serving()
        self.assertLess(asyncio.get_running_loop().time() - start, 1)
        writer.close()

    async def test_vanishing_mid_frame_and_fragmented_ok(self):
        reader, writer = await self.ws()
        writer.write(frame(0x1, b'{"t":"btn","name":"play","down":true}')[:7])
        writer.close()
        # A proper fragmented message, with a ping in between, is fine
        reader, writer = await self.ws()
        msg = b'{"t":"btn","name":"stop","down":true}'
        writer.write(frame(0x1, msg[:10], fin=False) + frame(0x9, b"hi") + frame(0x0, msg[10:]))
        pong = await asyncio.wait_for(reader.readexactly(4), 2)
        self.assertEqual(pong, b"\x8a\x02hi")
        await asyncio.sleep(0.05)
        self.assertIn([0x90, 0x5D, 0x7F], self.bridge.port.sent)
        writer.write(frame(0x8, struct.pack(">H", 1000)))
        self.assertEqual((await asyncio.wait_for(reader.read(), 2))[0], 0x88)
        writer.close()
        await self.assert_still_serving()

    # ----- JSON -----

    async def test_bad_json_and_wrong_types(self):
        page = FakePage()
        await page.connect(self.port)
        await page.receive()
        self.bridge.surface._last_refresh = 1e12     # no refresh requests in the way
        junk = ["not json", "[1, 2, 3]", "null", '"text"', "{}", "[[[[[[]]]]]]",
                "[" * 20000 + "]" * 20000, '{"t": "fader", "ch": 1, "v": NaN}',
                '{"t": "fader", "ch": 1, "v": Infinity}', '{"t": "vpot", "ch": 1, "d": -Infinity}']
        for text in junk:
            payload = text.encode()
            page.writer.write(frame(0x1, payload))
        events = [
            {"t": "fader", "ch": "1", "v": 100}, {"t": "fader", "ch": 1.5, "v": 100},
            {"t": "fader", "ch": True, "v": 100}, {"t": "fader", "ch": 99, "v": 100},
            {"t": "fader", "ch": -1, "v": 100}, {"t": "fader", "ch": 1, "v": "100"},
            {"t": "fader", "ch": 1, "v": None}, {"t": "fader", "ch": 1}, {"t": "fader", "v": 1},
            {"t": "fader", "ch": 2 ** 70, "v": 1}, {"t": "touch", "ch": [1], "down": True},
            {"t": "btn", "name": ["play"], "down": True}, {"t": "btn", "name": "nope", "down": True},
            {"t": "btn", "name": "mute", "ch": 8, "down": True}, {"t": "btn"},
            {"t": "vpot", "ch": 1, "d": "3"}, {"t": "jog", "d": True}, {"t": "jog"},
            {"t": "fader", "u": 1, "ch": 1, "v": 1}, {"t": "fader", "u": "0", "ch": 1, "v": 1},
            {"t": "fader", "u": True, "ch": 1, "v": 1}, {"t": "fader", "u": -1, "ch": 1, "v": 1},
            {"t": ["x"]}, {"t": None}, {"u": {}}, {"t": "ping", "id": {"deep": [1]}},
            {"t": "log", "msg": {"x": 1}},
        ]
        for event in events:
            page.send(event)
        page.send({"t": "ping", "id": 2})
        reply = await asyncio.wait_for(page.receive(), 2)
        while {"t": "pong", "id": 2} not in reply:
            reply = await asyncio.wait_for(page.receive(), 2)
        self.assertEqual(self.bridge.port.sent, [])
        self.assertEqual(len(self.bridge.clients), 1)    # still connected
        # A huge float is clamped, not an error
        page.send({"t": "fader", "ch": 1, "v": 1e300})
        page.send({"t": "vpot", "ch": 1, "d": -1e300})
        await asyncio.sleep(0.05)
        self.assertEqual(self.bridge.port.sent, [[0xE1, 0x7F, 0x7F], [0xB0, 0x11, 0x4F]])
        page.close()
        await self.assert_still_serving()

    async def test_flood_is_limited_and_logged_once(self):
        page = FakePage()
        await page.connect(self.port)
        await page.receive()
        many = json.dumps([{"t": "btn", "name": "play", "down": True}] * 100)
        for _ in range(60):
            page.writer.write(frame(0x1, many.encode()))
        page.writer.write(frame(0x1, json.dumps([{}] * 500).encode()))
        for _ in range(50):
            page.send({"t": "log", "msg": "spam"})
        await asyncio.sleep(0.3)
        self.assertLessEqual(len(self.bridge.port.sent), server_module.EVENT_BURST + 100)
        self.assertEqual(len([m for m in self.logs if "too fast" in m]), 1)
        self.assertLessEqual(len([m for m in self.logs if "spam" in m]), server_module.LOG_BURST)
        page.close()
        await self.assert_still_serving()

    async def test_page_that_stops_reading_is_dropped(self):
        # Close the reading side without telling the bridge: sends fail and the page goes.
        page = FakePage()
        await page.connect(self.port)
        await page.receive()
        page.send({"t": "touch", "ch": 0, "down": True})
        await asyncio.sleep(0.05)
        page.writer.transport.abort()
        for i in range(50):
            self.bridge.handle_midi([0xE0, i, 0x40])
            await asyncio.sleep(0.03)
        self.assertEqual(len(self.bridge.clients), 0)
        self.assertIn([0x90, 0x68, 0x00], self.bridge.port.sent)    # its touch was released
        await self.assert_still_serving()


if __name__ == "__main__":
    unittest.main()
