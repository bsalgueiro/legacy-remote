"""End-to-end test: a fake page talks to the bridge over a real WebSocket, with a fake MIDI port."""

import asyncio
import base64
import json
import os
import struct
import time
import unittest
from unittest import mock

from legacy_remote import server
from legacy_remote.errors import MultipleTempos
from legacy_remote.server import Bridge


class FakePort(object):
    def __init__(self, index, on_message):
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

    async def test_paused_devices_cant_control_logic(self):
        async def next_of(page, kind):
            while True:
                for event in await asyncio.wait_for(page.receive(), 2):
                    if event["t"] == kind:
                        return event

        async def settle(page):
            page.send({"t": "ping", "id": 1})       # still answered: the page stays connected
            await next_of(page, "pong")

        page = FakePage()
        await page.connect(self.port)
        self.assertIs((await page.receive())[0]["paused"], False)
        sent = self.bridge.port.sent
        page.send({"t": "touch", "ch": 0, "down": True})
        await settle(page)
        sent.clear()
        self.bridge.set_paused(True)
        self.assertEqual(sent, [[0x90, 0x68, 0]])           # the fader isn't held any more
        self.assertIs((await next_of(page, "paused"))["v"], True)
        sent.clear()
        self.bridge.menu = object()                         # used: an error, not only a message
        for event in ({"t": "fader", "ch": 0, "v": 9000}, {"t": "touch", "ch": 1, "down": True},
                      {"t": "btn", "name": "play", "down": True}, {"t": "vpot", "ch": 0, "d": 1},
                      {"t": "btn", "name": "low_latency", "down": True}, {"t": "tempo", "v": 100},
                      {"t": "btn", "name": "unmute_all", "down": True}, {"t": "jog", "d": 1},
                      {"t": "btn", "name": "solo_any", "down": True}):
            page.send(event)
        await settle(page)
        await asyncio.sleep(0.3)
        self.assertEqual(sent, [])
        self.assertIsNone(self.bridge._tempo_wanted)
        self.bridge.handle_midi([0x90, 0x5E, 0x7F])         # Logic plays: the page still shows it
        self.assertEqual((await next_of(page, "led"))["name"], "play")
        late = FakePage()
        await late.connect(self.port)
        self.assertIs((await late.receive())[0]["paused"], True)
        late.close()
        self.bridge.set_paused(False)
        self.assertIs((await next_of(page, "paused"))["v"], False)
        page.send({"t": "btn", "name": "play", "down": True})
        await settle(page)
        self.assertEqual(sent, [[0x90, 0x5E, 0x7F]])
        page.close()

    async def test_page_and_logic_round_trip(self):
        page = FakePage()
        await page.connect(self.port)
        hello = (await page.receive())[0]
        self.assertEqual(hello["t"], "state")
        self.assertEqual(len(hello["units"]), 1)
        # Positions Logic has not sent yet are unknown, not 0
        self.assertEqual(hello["units"][0]["faders"], [None] * 9)

        # Page -> Logic
        self.bridge.surface._last_refresh = 0   # past the 2 s limit since start-up
        page.send({"t": "touch", "ch": 1, "down": True})
        page.send({"t": "fader", "ch": 1, "v": 8192})
        page.send({"t": "btn", "name": "play", "down": True})
        await asyncio.sleep(0.05)
        sent = self.bridge.port.sent
        self.assertIn([0x90, 0x69, 0x7F], sent)
        # Touching a fader of unknown position asks Logic for its state again
        self.assertEqual(sum(1 for m in sent if m[:6] == [0xF0, 0, 0, 0x66, 0x14, 0x01]), 2)
        self.assertIn([0xE1, 0x00, 0x40], sent)
        self.assertIn([0x90, 0x5E, 0x7F], sent)

        # Logic -> page (batched)
        self.bridge.handle_midi([0xE3, 0x00, 0x20])
        self.bridge.handle_midi([0x90, 0x5E, 0x7F])
        events = []
        while not any(e.get("t") == "led" for e in events):
            events += await asyncio.wait_for(page.receive(), 1)
        self.assertIn({"t": "fader", "ch": 3, "v": 4096, "u": 0}, events)
        self.assertIn({"t": "led", "name": "play", "ch": None, "v": 1, "u": 0}, events)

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

    async def test_mute_lights_dont_flash_when_a_plugin_is_switched(self):
        def mutes(lit):
            for ch in range(8):
                self.bridge.handle_midi([0x90, 0x10 + ch, 0x7F if ch in lit else 0])

        def assign(text):
            for i, c in enumerate(text):
                self.bridge.handle_midi([0xB0, 0x4B - i, ord(c)])

        mutes([3])
        assign("PL")
        page = FakePage()
        await page.connect(self.port)
        await page.receive()
        with mock.patch.object(server, "MUTES_BACK", 0.15):
            assign("PM")              # as Logic does: the plug-ins' bypass, all, then the real ones
            mutes([0])
            await asyncio.sleep(0.05)
            assign("PL")
            mutes(range(8))
            await asyncio.sleep(0.05)
            mutes([3, 5])             # track 6 was really muted meanwhile
            events = []
            while not any(e.get("name") == "mute" for e in events):
                events += await asyncio.wait_for(page.receive(), 1)
        lights = {e["ch"]: e["v"] for e in events if e.get("name") == "mute"}
        self.assertEqual(lights, {0: 0, 1: 0, 2: 0, 3: 1, 4: 0, 5: 1, 6: 0, 7: 0})
        self.bridge.handle_midi([0x90, 0x13, 0])       # and from then on, at once
        self.assertIsNone(self.bridge._held_mutes)
        events = await asyncio.wait_for(page.receive(), 1)
        self.assertIn({"t": "led", "name": "mute", "ch": 3, "v": 0, "u": 0}, events)
        page.close()

    async def test_going_to_sends_reads_where_the_buses_go(self):
        """The displays as Logic showed them, message over the first unit included."""
        def lcd(unit, line1, line2):
            self.bridge.handle_midi([0xF0, 0, 0, 0x66, 0x15 if unit else 0x14, 0x12, 0]
                                    + [ord(c) for c in line1.ljust(56) + line2.ljust(56)] + [0xF7], unit)

        def assign(text):
            for i, c in enumerate(text):
                self.bridge.handle_midi([0xB0, 0x4B - i, ord(c)])

        def logic(messages):
            for msg in messages:
                if msg[:2] == [0x90, 0x28] and msg[2] and self.answers:
                    assign("C_")
                    lcd(0, "", "Volume Pan    TrkFmt Input  Output Auto   DisplP Setup  ")
                elif msg[:2] == [0x90, 0x23] and msg[2]:
                    assign("CS")
                    lcd(0, "Click  Guia   RefrnT Channel Strip parameter: -  SNARES ",
                        "       --     --                   Bus 2  Bus 28 Bus 27 ")
                    lcd(1, "SC K   MAIN T RvbDrm DelDrm ComDrm FXDrms Reverb Delay  ",
                        "Bus 29 B 114  Bus 33 Bus 34 Bus 35 Bus 36 Bus 24 Bus 24 ")
                elif msg[:2] == [0x90, 0x29] and msg[2]:
                    assign("S1")

        self.bridge = Bridge("", FakePort, log=lambda *a: None, extenders=1)
        server = await self.bridge.start("127.0.0.1", 0)
        self.addAsyncCleanup(server.wait_closed)
        self.addCleanup(server.close)
        port, sent = self.bridge.port, []
        port.send = lambda messages: (sent.extend(messages), logic(messages))
        page = FakePage()
        await page.connect(server.sockets[0].getsockname()[1])
        self.assertEqual((await page.receive())[0]["inputs"], {})
        assign("PN")
        lcd(0, "Click  Guia   RefrnT DRUMSP EZDrm3 SamplP KICK S SNARES ", "")
        lcd(1, "SC K   MAIN T RvbDrm DelDrm ComDrm FXDrms Reverb Delay  ", "")
        await asyncio.sleep(0.3)
        await page.receive()

        self.answers = True
        page.send({"t": "btn", "name": "send", "down": True})
        page.send({"t": "btn", "name": "send", "down": False})
        events = []
        while not [e for e in events if e["t"] == "assign" and e["text"] == "S1"]:
            events += await asyncio.wait_for(page.receive(), 3)
        names = [e["v"] for e in events if e["t"] == "inputs"][0]
        self.assertEqual(names, {"2": ["SamplP"], "28": ["KICK S"], "27": ["SNARES"], "29": ["SC K"],
                                 "114": ["MAIN T"], "33": ["RvbDrm"], "34": ["DelDrm"], "35": ["ComDrm"],
                                 "36": ["FXDrms"], "24": ["Reverb", "Delay"]})
        self.assertEqual([m for m in sent if m[0] == 0x90],
                         [[0x90, 0x28, 0x7F], [0x90, 0x23, 0x7F], [0x90, 0x23, 0], [0x90, 0x28, 0],
                          [0x90, 0x29, 0x7F], [0x90, 0x29, 0]])
        self.assertNotIn("C", "".join(e["text"] for e in events if e["t"] == "assign"))

        # Again soon after: straight to Sends. Later, without an answer from Logic: Sends all the same.
        del sent[:]
        assign("PN")
        page.send({"t": "btn", "name": "send", "down": True})
        await asyncio.sleep(0.1)
        self.assertEqual(sent, [[0x90, 0x29, 0x7F]])
        self.answers = False
        assign("PN")
        self.bridge._inputs_next = 0
        del sent[:]
        page.send({"t": "btn", "name": "send", "down": True})
        await asyncio.sleep(0.8)
        self.assertEqual(sent, [[0x90, 0x28, 0x7F], [0x90, 0x28, 0], [0x90, 0x29, 0x7F]])
        self.assertEqual(self.bridge.inputs, names)
        page.close()

    async def test_pages_opened_in_sends_get_the_track_names(self):
        def lcd(line1, line2=""):
            self.bridge.handle_midi([0xF0, 0, 0, 0x66, 0x14, 0x12, 0]
                                    + [ord(c) for c in line1.ljust(56) + line2.ljust(56)] + [0xF7])

        def assign(text):
            for i, c in enumerate(text):
                self.bridge.handle_midi([0xB0, 0x4B - i, ord(c)])

        names = "Click  Guia   RefrnT DRUMSP EZDrm3 SamplP KICK S SNARES "
        assign("PN")
        lcd(names)
        await asyncio.sleep(0.2)
        # None of these are track names: a message, a fader being moved, a menu.
        for line1, line2 in (("Click  Guia   RefrnT DRUMSP Pan/Surround parameter: Pan ", ""),
                             ("Click  Volume        DRUMSP EZDrm3 SamplP KICK S SNARES ", ""),
                             ("", "Volume Pan    TrkFmt Input  Output Auto   DisplP Setup  ")):
            lcd(line1, line2)
            await asyncio.sleep(0.2)
        assign("DL")
        lcd("Sen1In Sen2In Sen3In Sen4In Sen5In Sen6In Sen7In Sen8In ", "Bus 33 --     --     ")
        await asyncio.sleep(0.2)
        page = FakePage()
        await page.connect(self.port)
        self.assertEqual((await page.receive())[0]["names"], [names])
        page.close()

    async def test_starts_in_the_volume_view(self):
        for text, expected in (("DL", [[0x90, 0x2A, 0x7F], [0x90, 0x2A, 0]]), ("PN", [])):
            bridge = Bridge("", FakePort, log=lambda *a: None)
            server = await bridge.start("127.0.0.1", 0)
            bridge.port.sent.clear()
            for i, c in enumerate(text):
                bridge.handle_midi([0xB0, 0x4B - i, ord(c)])
            await asyncio.sleep(1.1)
            self.assertEqual(bridge.port.sent, expected)
            server.close()
            await server.wait_closed()
            bridge.close()

    async def test_mute_and_solo_for_all_tracks(self):
        MUTE, SOLO, SELECT, OPTION = 0x10, 0x08, 0x18, 0x47

        def light(number, on):
            self.bridge.handle_midi([0x90, number, 0x7F if on else 0])

        def assign(text):
            for i, c in enumerate(text):
                self.bridge.handle_midi([0xB0, 0x4B - i, ord(c)])

        def press(number):
            return [(number, True), (number, False)]

        page = FakePage()
        await page.connect(self.port)
        await page.receive()

        async def tap(name, wait=0.6):
            self.bridge.port.sent.clear()
            page.send({"t": "btn", "name": name, "down": True})
            page.send({"t": "btn", "name": name, "down": False})
            await asyncio.sleep(wait)
            return [(m[1], m[2] > 0) for m in self.bridge.port.sent]

        def shown():
            leds = self.bridge.snapshot()["units"][0]["leds"]
            return leds["unmute_all"], leds["solo_any"]

        flashing = [False]

        async def flash():
            while True:
                for on in (True, False):
                    if flashing[0]:
                        light(MUTE + 0, on)
                    await asyncio.sleep(0.3)
        task = asyncio.ensure_future(flash())
        try:
            assign("PN")
            # Nothing muted: nothing is pressed (Option with an unlit one could mute them all).
            self.assertEqual(await tap("unmute_all"), [])
            # Nothing soloed, now or before: the selected track.
            light(SELECT + 4, True)
            self.assertEqual(await tap("solo_any"), press(SOLO + 4))
            light(MUTE + 3, True)
            await asyncio.sleep(0.3)
            self.assertEqual(shown(), (1, 0))
            self.assertEqual(await tap("unmute_all"), [(OPTION, True)] + press(MUTE + 3) + [(OPTION, False)])
            light(MUTE + 3, False)

            # Two tracks soloed: both cleared, and both brought back.
            light(SOLO + 1, True)
            light(SOLO + 5, True)
            await asyncio.sleep(0.3)
            self.assertEqual(shown(), (0, 1))
            self.assertEqual(await tap("solo_any"), press(SOLO + 1) + press(SOLO + 5))
            light(SOLO + 1, False)
            light(SOLO + 5, False)
            await asyncio.sleep(0.3)
            self.assertEqual(shown(), (0, 0))
            self.assertEqual(await tap("solo_any"), press(SOLO + 1) + press(SOLO + 5))

            # With a solo on, the others' lights flash. Only 6 is muted.
            light(SOLO + 1, True)
            light(MUTE + 6, True)
            flashing[0] = True
            self.assertEqual(await tap("unmute_all", 2), [(OPTION, True)] + press(MUTE + 6) + [(OPTION, False)])
            self.assertEqual(shown(), (1, 1))
            light(MUTE + 6, False)
            self.assertEqual(await tap("unmute_all", 2), [])
            self.assertEqual(shown(), (0, 1))
            flashing[0] = False
            light(MUTE + 0, False)

            # In Sends those buttons and lights are the sends' own.
            assign("DL")
            light(SOLO + 1, False)
            light(SOLO + 2, True)
            for name in ("unmute_all", "solo_any"):
                self.assertEqual(await tap(name), [])
            self.bridge.port.sent.clear()
            page.send({"t": "btn", "name": "mute", "u": 0, "ch": 0, "down": True})
            await asyncio.sleep(0.1)
            self.assertEqual(self.bridge.port.sent, [])

            # Logic brings the tracks' own lights back just before it says that it left.
            light(SOLO + 2, False)
            light(SOLO + 7, True)
            assign("PN")
            self.assertEqual(await tap("solo_any"), press(SOLO + 7))
        finally:
            task.cancel()
            page.close()

    async def test_solo_message_isnt_a_track_name(self):
        def lcd(offset, text):
            self.bridge.handle_midi([0xF0, 0, 0, 0x66, 0x14, 0x12, offset] + [ord(c) for c in text] + [0xF7])

        def names():
            return self.bridge.snapshot()["names"][0]

        for i, c in enumerate("PN"):
            self.bridge.handle_midi([0xB0, 0x4B - i, ord(c)])
        tracks = "Click  Guia   RefrnT DRUMSP EZDrm3 SamplP KICK S SNARES "
        lcd(0, tracks + "0      " * 8)
        await asyncio.sleep(0.4)
        self.assertEqual(names(), tracks)
        # As recorded: Solo on the fifth track, pressed again and again, each time for 2 seconds.
        for value in ("Soloed", "--    ", "Soloed"):
            lcd(28, "Solo          ")
            lcd(84, value)
            await asyncio.sleep(1.5)
            self.assertEqual(names(), tracks)
        await asyncio.sleep(0.5)
        lcd(28, "EZDrm3 SamplP ")
        lcd(84, "0      ")
        await asyncio.sleep(3)
        self.assertEqual(names(), tracks)
        # Three tracks soloed together.
        for at in (0, 14, 28):
            lcd(at, "Solo          ")
        await asyncio.sleep(1)
        self.assertEqual(names(), tracks)
        lcd(0, tracks)
        await asyncio.sleep(0.4)
        # A track that's really renamed, and going to other tracks (at once).
        lcd(28, "Solo   ")
        await asyncio.sleep(3)
        self.assertEqual(names(), tracks.replace("EZDrm3 ", "Solo   "))
        lcd(0, "".join(("Othr %d" % i).ljust(7) for i in range(8)))
        await asyncio.sleep(0.4)
        self.assertTrue(names().startswith("Othr 0"))

    async def test_closing_a_project(self):
        def lcd(line1, line2=""):
            text = line1.ljust(56) + line2.ljust(56)
            self.bridge.handle_midi([0xF0, 0, 0, 0x66, 0x14, 0x12, 0] + [ord(c) for c in text] + [0xF7])

        def assign(text):
            for i, c in enumerate(text):
                self.bridge.handle_midi([0xB0, 0x4B - i, ord(c)])

        def names():
            return self.bridge.snapshot()["names"][0]

        async def told():
            events = []
            try:
                while True:
                    events += await asyncio.wait_for(page.receive(), 0.1)
            except asyncio.TimeoutError:
                return [e["v"] for e in events if e["t"] == "names"]

        page = FakePage()
        await page.connect(self.port)
        tracks = "Click  Guia   RefrnT DRUMSP EZDrm3 SamplP KICK S SNARES "
        assign("PN")
        lcd(tracks, "0      " * 8)
        await asyncio.sleep(0.4)
        self.assertEqual(await told(), [tracks])
        # As recorded: Logic asks what to do with the changes. It can stay like that for long.
        lcd('Do you want to save the changes made to the document "B ', " " * 35 + "Save   Don'tS Cancel ")
        await asyncio.sleep(3)
        self.assertEqual(names(), tracks)
        # Cancel: everything is back.
        lcd(tracks, "0      " * 8)
        await asyncio.sleep(0.4)
        self.assertEqual(await told(), [])
        # The displays go blank for a moment when the view changes, too.
        assign("  ")
        lcd("")
        await asyncio.sleep(0.3)
        assign("PN")
        lcd(tracks, "0      " * 8)
        await asyncio.sleep(1)
        self.assertEqual((names(), await told()), (tracks, []))
        # Don't save: the project closes, and its names go.
        lcd("")
        assign("  ")
        await asyncio.sleep(1.2)
        self.assertEqual(await told(), [" " * 56])
        self.assertIsNone(names())
        # Another one opens, with only two tracks: they show at once.
        assign("@@")
        lcd("Logic Pro -")
        await asyncio.sleep(0.3)
        assign("PN")
        lcd("")
        await asyncio.sleep(0.3)
        lcd("Piano  Bass   ", "0      0      ")
        await asyncio.sleep(0.4)
        self.assertEqual((await told())[-1], "Piano  Bass   ".ljust(56))
        page.close()

    async def test_volume_faders_cant_move_sends(self):
        def assign(text):
            for i, c in enumerate(text):
                self.bridge.handle_midi([0xB0, 0x4B - i, ord(c)])

        async def sent(*events):
            self.bridge.port.sent.clear()
            for event in events:
                page.send(event)
            await asyncio.sleep(0.05)
            return [m for m in self.bridge.port.sent if m[0] & 0xF0 == 0xE0 or m[0] == 0x90]

        page = FakePage()
        await page.connect(self.port)
        await page.receive()
        for ch in range(9):
            self.bridge.handle_midi([0xE0 | ch, 0, 0x40])
        volume = {"t": "fader", "u": 0, "ch": 1, "v": 8192}
        send = {"t": "fader", "u": 0, "ch": 1, "v": 4096, "sends": True}
        assign("PN")
        self.assertEqual(await sent(volume, send), [[0xE1, 0x00, 0x40]])
        await sent({"t": "touch", "u": 0, "ch": 1, "down": True})
        assign("DL")        # another device opened one track's sends
        self.assertEqual(await sent(volume, {"t": "touch", "u": 0, "ch": 2, "down": True}, send),
                         [[0xE1, 0x00, 0x20]])
        self.assertEqual(await sent({"t": "touch", "u": 0, "ch": 1, "down": False}), [[0x90, 0x69, 0x00]])
        self.assertEqual(await sent({"t": "fader", "u": 0, "ch": 8, "v": 8192}), [[0xE8, 0x00, 0x40]])

        # The knobs choose the sends' buses there, and pan in the volume view.
        turn, press = {"t": "vpot", "u": 0, "ch": 1, "d": 2}, {"t": "btn", "name": "vpot", "u": 0, "ch": 1, "down": True}
        for text, ours in (("DL", True), ("PN", False)):
            assign(text)
            self.bridge.port.sent.clear()
            for sends in (not ours, ours):
                page.send(dict(turn, sends=sends))
                page.send(dict(press, sends=sends))
            await asyncio.sleep(0.05)
            self.assertEqual(self.bridge.port.sent, [[0xB0, 0x11, 0x02], [0x90, 0x21, 0x7F]])
        page.close()

    async def test_extenders(self):
        bridge = Bridge(".", FakePort, log=lambda *a: None, extenders=2)
        server = await bridge.start("127.0.0.1", 0)
        for unit in bridge.units:
            # At start-up every unit asks Logic to send its state again
            self.assertEqual(unit.port.sent[0][4:6], [unit.surface.model, 0x01])
            unit.port.sent.clear()
        try:
            page = FakePage()
            await page.connect(server.sockets[0].getsockname()[1])
            hello = (await page.receive())[0]
            self.assertEqual(len(hello["units"]), 3)
            # Extender answers Logic's query as model 0x15 with its own serial
            reply = bridge.units[2].surface.from_logic([0xF0, 0, 0, 0x66, 0x15, 0x00, 0xF7])
            self.assertEqual(reply[0][4:6], [0x15, 0x01])
            self.assertEqual(reply[0][12], ord("2"))
            # Page events go to the right unit's port
            page.send({"t": "fader", "u": 2, "ch": 5, "v": 16383})
            page.send({"t": "btn", "u": 1, "name": "mute", "ch": 0, "down": True})
            await asyncio.sleep(0.05)
            self.assertEqual(bridge.units[2].port.sent, [[0xE5, 0x7F, 0x7F]])
            self.assertEqual(bridge.units[1].port.sent, [[0x90, 0x10, 0x7F]])
            self.assertEqual(bridge.units[0].port.sent, [])
            # Logic -> page events carry the unit
            bridge.handle_midi([0x90, 0x08, 0x7F], 1)
            events = await asyncio.wait_for(page.receive(), 1)
            while not any(e.get("t") == "led" for e in events):
                events += await asyncio.wait_for(page.receive(), 1)
            self.assertIn({"t": "led", "name": "solo", "ch": 0, "v": 1, "u": 1}, events)
            # Disconnect releases the held button on the extender
            bridge.units[1].port.sent.clear()
            page.close()
            await asyncio.sleep(0.1)
            self.assertEqual(bridge.units[1].port.sent, [[0x90, 0x10, 0x00]])
        finally:
            server.close()
            await server.wait_closed()
            bridge.close()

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


class FakeMenu(object):
    """Stands in for LogicMenu: Logic's Low Latency mode as a flag."""

    def __init__(self, on=False, allowed=True):
        self.on = on
        self.allowed = allowed
        self.toggles = 0
        self.bpm = 120.0
        self.asked = []
        self.slow = 0            # seconds Logic takes to change the tempo
        self.multiple = False    # a project with tempo changes
        self.on_alert = None
        self.dark = False        # the Mac's screen is off

    def screen_off(self):
        return self.dark

    def _check(self):
        if not self.allowed:
            from legacy_remote.errors import NoPermission
            raise NoPermission("not allowed assistive access")

    def low_latency(self):
        self._check()
        return self.on

    def toggle_low_latency(self):
        self._check()
        self.toggles += 1
        self.on = not self.on
        return True

    def create_marker(self):
        self._check()
        self.markers = getattr(self, "markers", 0) + 1
        return True

    def close_write_alert(self):
        self._check()
        self.write_alerts = getattr(self, "write_alerts", 0) + 1
        return True

    def tempo(self):
        self._check()
        return self.bpm

    def set_tempo(self, bpm):
        self._check()
        self.asked.append(bpm)
        time.sleep(self.slow)
        if self.on_alert:
            self.on_alert()
        if self.multiple:
            raise MultipleTempos(self.bpm)
        if self.bpm is not None:
            self.bpm = bpm
        return self.bpm


class LowLatencyTest(unittest.IsolatedAsyncioTestCase):
    async def start(self, menu):
        web = os.path.join(os.path.dirname(__file__), "..", "..", "web")
        self.logs = []
        self.bridge = Bridge(web, FakePort, log=self.logs.append, logic_menu=menu)
        self.server = await self.bridge.start("127.0.0.1", 0)
        self.page = FakePage()
        await self.page.connect(self.server.sockets[0].getsockname()[1])
        return (await self.page.receive())[0]

    async def asyncTearDown(self):
        self.page.close()
        self.server.close()
        await self.server.wait_closed()
        self.bridge.close()

    async def next_led(self):
        while True:
            for event in await asyncio.wait_for(self.page.receive(), 2):
                if event.get("t") == "led" and event.get("name") == "low_latency":
                    return event

    async def test_button_toggles_logic_and_lights_up(self):
        menu = FakeMenu(on=False)
        await self.start(menu)
        self.page.send({"t": "btn", "name": "low_latency", "down": True})
        self.page.send({"t": "btn", "name": "low_latency", "down": False})
        event = await self.next_led()
        self.assertEqual((event["v"], event["u"], event["ch"]), (1, 0, None))
        self.assertEqual(menu.toggles, 1)          # the release doesn't toggle again
        # It never reaches Logic as MIDI
        self.assertEqual(self.bridge.port.sent[1:], [])

        self.page.send({"t": "btn", "name": "low_latency", "down": True})
        self.assertEqual((await self.next_led())["v"], 0)

    async def test_new_pages_see_the_current_state(self):
        await self.start(FakeMenu(on=True))
        self.bridge.low_latency = True
        page = FakePage()
        await page.connect(self.server.sockets[0].getsockname()[1])
        hello = (await page.receive())[0]
        page.close()
        self.assertEqual(hello["units"][0]["leds"].get("low_latency"), 1)

    async def test_without_permission_it_explains_once(self):
        menu = FakeMenu(allowed=False)
        await self.start(menu)
        for _ in range(2):
            self.page.send({"t": "btn", "name": "low_latency", "down": True})
            await asyncio.sleep(0.1)
        self.assertEqual(len([m for m in self.logs if "Accessibility" in m]), 1)
        self.assertIsNone(self.bridge.low_latency)

    async def test_marker_creates_a_marker_in_logic(self):
        menu = FakeMenu()
        hello = await self.start(menu)
        self.assertIs(hello["menu"], True)
        self.page.send({"t": "btn", "name": "marker", "down": True})
        self.page.send({"t": "btn", "name": "marker", "down": False})
        await asyncio.sleep(0.1)
        self.assertEqual(menu.markers, 1)
        self.assertEqual(self.bridge.port.sent[1:], [])     # not Mackie Control's Marker

    async def test_write_closes_logics_alert_and_still_reaches_logic(self):
        menu = FakeMenu()
        await self.start(menu)
        self.page.send({"t": "btn", "name": "write", "down": True})
        self.page.send({"t": "btn", "name": "write", "down": False})
        await asyncio.sleep(0.1)
        self.assertEqual(menu.write_alerts, 1)              # once: not on the release
        self.assertIn([0x90, 0x4B, 0x7F], self.bridge.port.sent)

    async def test_write_without_permission_leaves_the_alert(self):
        menu = FakeMenu()
        await self.start(menu)
        self.bridge.allow_menu(False)
        self.page.send({"t": "btn", "name": "write", "down": True})
        await asyncio.sleep(0.1)
        self.assertFalse(hasattr(menu, "write_alerts"))

    async def test_marker_is_hidden_without_permission(self):
        await self.start(FakeMenu())
        self.bridge.allow_menu(False)
        events = await asyncio.wait_for(self.page.receive(), 2)
        self.assertIn({"t": "menu", "v": False}, events)
        self.page.send({"t": "btn", "name": "marker", "down": True})
        await asyncio.sleep(0.1)
        self.assertFalse(hasattr(self.bridge.menu, "markers"))
        self.bridge.allow_menu(True)
        events = await asyncio.wait_for(self.page.receive(), 2)
        self.assertIn({"t": "menu", "v": True}, events)

    async def test_marker_hides_when_macos_refuses(self):
        menu = FakeMenu(allowed=False)
        await self.start(menu)
        self.page.send({"t": "btn", "name": "marker", "down": True})
        events = await asyncio.wait_for(self.page.receive(), 2)
        self.assertIn({"t": "menu", "v": False}, events)

    async def test_light_waits_while_logic_is_slow_to_switch(self):
        menu = FakeMenu(on=False)
        await self.start(menu)
        self.bridge.low_latency = False
        menu.toggle_low_latency = lambda: True       # the click is sent, Logic hasn't switched yet
        self.page.send({"t": "btn", "name": "low_latency", "down": True})
        self.assertEqual((await self.next_led())["v"], 1)
        await self.bridge._check_low_latency()        # Logic still shows it off
        self.assertTrue(self.bridge.low_latency)      # the light stays on
        menu.on = True                                # Logic gets there
        await self.bridge._check_low_latency()
        self.assertIsNone(self.bridge._expect)
        self.assertTrue(self.bridge.low_latency)


class TempoTest(LowLatencyTest):
    """Uses LowLatencyTest's set-up; its tests run again here with a tempo around."""

    async def next_tempo(self):
        while True:
            for event in await asyncio.wait_for(self.page.receive(), 3):
                if event.get("t") == "tempo":
                    return event["v"]

    async def test_page_follows_and_changes_the_tempo(self):
        menu = FakeMenu()
        hello = await self.start(menu)
        self.assertIsNone(hello["tempo"])
        self.assertEqual(await self.next_tempo(), 120.0)
        menu.bpm = 106.765                     # changed in Logic
        self.assertEqual(await self.next_tempo(), 106.765)
        self.page.send({"t": "tempo", "v": 98.5})
        self.assertEqual(await self.next_tempo(), 98.5)
        self.assertEqual(menu.bpm, 98.5)

    async def test_quick_taps_dont_queue_up(self):
        menu = FakeMenu()
        menu.slow = 0.2
        await self.start(menu)
        for bpm in range(121, 141):
            self.page.send({"t": "tempo", "v": bpm})
        self.assertEqual(await self.next_tempo(), 140)
        self.assertLessEqual(len(menu.asked), 3)

    async def test_says_when_the_project_has_several_tempos(self):
        menu = FakeMenu()
        menu.multiple = True
        await self.start(menu)
        other = FakePage()
        await other.connect(self.server.sockets[0].getsockname()[1])
        await other.receive()
        self.page.send({"t": "tempo", "v": 90})
        events = []
        while not [e for e in events if e["t"] == "tempo_refused"]:
            events += await asyncio.wait_for(self.page.receive(), 3)
        self.assertEqual([e["v"] for e in events if e["t"] == "tempo"], [120.0])   # goes back to it
        told = await asyncio.wait_for(other.receive(), 3)
        other.close()
        self.assertEqual([e["t"] for e in told], ["tempo"])     # only who asked gets the message

    def show(self, text, knob):
        """Logic writes over the first unit's display and moves its first knob."""
        lcd = [0xF0, 0, 0, 0x66, 0x14, 0x12, 0] + [ord(c) for c in text.ljust(56)] + [0xF7]
        for msg in (lcd, [0xB0, 0x30, knob]):
            self.bridge.loop.call_soon_threadsafe(self.bridge.handle_midi, msg)

    async def display_events(self, seconds):
        seen = []
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            try:
                events = await asyncio.wait_for(self.page.receive(), end - time.monotonic())
            except asyncio.TimeoutError:
                break
            seen += [e for e in events if e["t"] in ("lcd", "vpot", "fader")]
        return seen

    async def test_pages_dont_see_logics_alert_on_the_displays(self):
        menu = FakeMenu()
        menu.multiple = True
        await self.start(menu)
        self.show("Kick   Snare", 6)
        await self.display_events(0.3)

        def alert():
            self.show("Multiple tempo events detected!", 33)
            time.sleep(0.2)
            # Logic puts its displays back a moment after the alert has gone
            self.bridge.loop.call_soon_threadsafe(
                lambda: self.bridge.loop.call_later(0.3, self.show, "Kick   Snare", 6))
            self.bridge.loop.call_soon_threadsafe(self.bridge.handle_midi, [0xE0, 0, 0x40])

        menu.on_alert = alert
        self.page.send({"t": "tempo", "v": 90})
        seen = await self.display_events(1.6)
        self.assertEqual([e["v"] for e in seen if e["t"] == "vpot"], [6])
        texts = [e["lines"][0][:12] for e in seen if e["t"] == "lcd"]
        self.assertEqual(set(texts), {"Kick   Snare"})
        self.assertTrue([e for e in seen if e["t"] == "fader"])       # the rest isn't held back
        self.show("Snare", 7)                                         # and now the displays aren't either
        self.assertEqual([e["v"] for e in await self.display_events(0.3) if e["t"] == "vpot"], [7])

    async def test_displays_come_back_even_if_logic_shows_something_else(self):
        menu = FakeMenu()
        menu.multiple = True
        await self.start(menu)
        menu.on_alert = lambda: self.show("Another view", 9)
        self.page.send({"t": "tempo", "v": 90})
        seen = await self.display_events(3.2)
        self.assertEqual([e["v"] for e in seen if e["t"] == "vpot"], [9])
        self.assertIsNone(self.bridge._held)

    async def tempo_events(self, seconds):
        seen = []
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            try:
                events = await asyncio.wait_for(self.page.receive(), end - time.monotonic())
            except asyncio.TimeoutError:
                break
            seen += [(e["t"], e.get("v", e.get("reason"))) for e in events if e["t"].startswith("tempo")]
        return seen

    async def test_tempo_stays_while_the_screen_is_off(self):
        from legacy_remote import server
        self.addCleanup(setattr, server, "LOGIC_POLL", server.LOGIC_POLL)
        server.LOGIC_POLL = 0.1
        menu = FakeMenu()
        await self.start(menu)
        self.bridge.surface.logic_online = True
        await self.tempo_events(0.3)
        self.assertEqual(self.bridge.tempo, 120.0)
        menu.dark, menu.bpm = True, None
        self.assertEqual(await self.tempo_events(1.0), [])
        self.page.send({"t": "tempo", "v": 130})
        self.assertEqual(sorted(await self.tempo_events(0.3)), [("tempo", 120.0), ("tempo_refused", "screen")])
        menu.dark, menu.bpm = False, 97.0                    # back on
        self.assertEqual(await self.tempo_events(0.4), [("tempo", 97.0)])
        menu.bpm = None                                      # really gone from the control bar
        self.assertEqual(await self.tempo_events(1.0), [("tempo", None)])

    async def test_bad_tempos_are_ignored(self):
        menu = FakeMenu()
        await self.start(menu)
        for bad in (None, "120", True, 0, 4.9, 991, -10, float("nan"), float("inf"), [120], {}):
            self.page.send({"t": "tempo", "v": bad})
        await asyncio.sleep(0.2)
        self.assertEqual(menu.asked, [])


class TrackNamesTest(unittest.TestCase):
    """Recorded from Logic 11, leaving the plug-ins list: some strips keep the list's cells."""

    def test_the_plug_ins_list_is_not_taken_for_track_names(self):
        from legacy_remote import inputs
        for line in ("DMB-Ra St Out Master Ins4Pl                         ",
                     "Ins1Pl Ins2Pl Ins3Pl Ins4Pl Ins5Pl Ins6Pl Ins7Pl Ins8Pl ",
                     "Ins1Pl Ins2Pl Select Ins4Pl Ins5Pl Ins6Pl Ins7Pl Ins8Pl "):
            self.assertIsNone(inputs.track_names([line, ""]), line)
        names = "DMB-Ra St Out Master                                    "
        self.assertEqual(inputs.track_names([names, "0      0"]), names)
