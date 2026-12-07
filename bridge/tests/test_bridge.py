"""End-to-end test: a fake page talks to the bridge over a real WebSocket, with a fake MIDI port."""

import asyncio
import base64
import json
import os
import struct
import unittest

from legacy_remote.server import Bridge


class FakePort(object):
    def __init__(self, on_message):
        self.name = "fake"
        self.sent = []

    def send(self, messages):
        self.sent.extend(messages)

    def close(self):
        pass


class FakePage(object):
    """Minimal WebSocket client (masked frames, as browsers send them)."""

    async def connect(self, port):
        self.reader, self.writer = await asyncio.open_connection("127.0.0.1", port)
        key = base64.b64encode(os.urandom(16)).decode()
        self.writer.write(("GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\n"
                           "Connection: Upgrade\r\nSec-WebSocket-Key: %s\r\n"
                           "Sec-WebSocket-Version: 13\r\n\r\n" % key).encode())
        head = await self.reader.readuntil(b"\r\n\r\n")
        assert head.startswith(b"HTTP/1.1 101"), head

    def send(self, obj):
        payload = json.dumps(obj).encode()
        mask = os.urandom(4)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        assert len(payload) < 126
        self.writer.write(bytes([0x81, 0x80 | len(payload)]) + mask + masked)

    async def receive(self):
        head = await self.reader.readexactly(2)
        length = head[1] & 0x7F
        if length == 126:
            length = struct.unpack(">H", await self.reader.readexactly(2))[0]
        return json.loads((await self.reader.readexactly(length)).decode())

    def close(self):
        self.writer.close()


class BridgeTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        web = os.path.join(os.path.dirname(__file__), "..", "..", "web")
        self.bridge = Bridge(web, FakePort, log=lambda *a: None)
        self.server = await self.bridge.start("127.0.0.1", 0)
        self.port = self.server.sockets[0].getsockname()[1]

    async def asyncTearDown(self):
        self.server.close()
        await self.server.wait_closed()
        self.bridge.close()

    async def test_page_and_logic_round_trip(self):
        page = FakePage()
        await page.connect(self.port)
        hello = (await page.receive())[0]
        self.assertEqual(hello["t"], "state")
        self.assertEqual(len(hello["faders"]), 9)

        # Page -> Logic
        page.send({"t": "touch", "ch": 1, "down": True})
        page.send({"t": "fader", "ch": 1, "v": 8192})
        page.send({"t": "btn", "name": "play", "down": True})
        await asyncio.sleep(0.05)
        sent = self.bridge.port.sent
        self.assertIn([0x90, 0x69, 0x7F], sent)
        self.assertIn([0xE1, 0x00, 0x40], sent)
        self.assertIn([0x90, 0x5E, 0x7F], sent)

        # Logic -> page (batched)
        self.bridge.handle_midi([0xE3, 0x00, 0x20])
        self.bridge.handle_midi([0x90, 0x5E, 0x7F])
        events = []
        while not any(e.get("t") == "led" for e in events):
            events += await asyncio.wait_for(page.receive(), 1)
        self.assertIn({"t": "fader", "ch": 3, "v": 4096}, events)
        self.assertIn({"t": "led", "name": "play", "ch": None, "v": 1}, events)

        # Ping
        page.send({"t": "ping", "id": 7})
        reply = await asyncio.wait_for(page.receive(), 1)
        while {"t": "pong", "id": 7} not in reply:
            reply = await asyncio.wait_for(page.receive(), 1)

        # Disconnecting releases the held fader touch and play button
        self.bridge.port.sent.clear()
        page.close()
        await asyncio.sleep(0.1)
        self.assertIn([0x90, 0x69, 0x00], self.bridge.port.sent)
        self.assertIn([0x90, 0x5E, 0x00], self.bridge.port.sent)
        self.assertEqual(len(self.bridge.clients), 0)

    async def test_static_files(self):
        reader, writer = await asyncio.open_connection("127.0.0.1", self.port)
        writer.write(b"GET / HTTP/1.1\r\nHost: x\r\n\r\n")
        data = await reader.read()
        self.assertTrue(data.startswith(b"HTTP/1.1 200"))
        reader, writer = await asyncio.open_connection("127.0.0.1", self.port)
        writer.write(b"GET /../bridge/legacy_remote/server.py HTTP/1.1\r\nHost: x\r\n\r\n")
        data = await reader.read()
        self.assertTrue(data.startswith(b"HTTP/1.1 404"))


if __name__ == "__main__":
    unittest.main()
