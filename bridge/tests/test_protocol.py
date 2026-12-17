import unittest

from legacy_remote.midiparse import MidiStreamParser
from legacy_remote.mackie import MackieSurface, SYSEX_HEADER, SERIAL
from legacy_remote.websocket import accept_key, encode_frame


class MidiParserTest(unittest.TestCase):
    def test_running_status_and_split_sysex(self):
        p = MidiStreamParser()
        out = p.feed([0x90, 0x10, 0x7F, 0x11, 0x00, 0xF0, 0x00, 0x00])
        self.assertEqual(out, [[0x90, 0x10, 0x7F], [0x90, 0x11, 0x00]])
        out = p.feed([0x66, 0x14, 0x00, 0xF7, 0xD0, 0x35])
        self.assertEqual(out, [[0xF0, 0, 0, 0x66, 0x14, 0, 0xF7], [0xD0, 0x35]])

    def test_realtime_inside_sysex(self):
        p = MidiStreamParser()
        self.assertEqual(p.feed([0xF0, 0x01, 0xF8, 0x02, 0xF7]), [[0xF8], [0xF0, 0x01, 0x02, 0xF7]])


class MackieTest(unittest.TestCase):
    def setUp(self):
        self.events = []
        self.s = MackieSurface(self.events.append)

    def test_handshake(self):
        reply = self.s.from_logic(SYSEX_HEADER + [0x00, 0xF7])
        self.assertEqual(reply[0][5], 0x01)
        self.assertEqual(reply[0][6:13], SERIAL)
        reply = self.s.from_logic(SYSEX_HEADER + [0x02] + SERIAL + [1, 2, 3, 4, 0xF7])
        self.assertEqual(reply, [SYSEX_HEADER + [0x03] + SERIAL + [0xF7]])
        self.assertTrue(self.s.logic_online)
        reply = self.s.from_logic(SYSEX_HEADER + [0x13, 0x00, 0xF7])
        self.assertEqual(reply[0][5], 0x14)

    def test_fader_from_logic(self):
        self.s.from_logic([0xE2, 0x7F, 0x7F])
        self.assertEqual(self.s.faders[2], 16383)
        self.assertIn({"t": "fader", "ch": 2, "v": 16383}, self.events)

    def test_leds(self):
        self.s.from_logic([0x90, 0x5E, 0x7F])   # play on
        self.s.from_logic([0x90, 0x12, 0x01])   # mute strip 2 blinking
        self.assertEqual(self.s.leds, {"play": 1, "mute2": 2})
        self.assertIn({"t": "led", "name": "mute", "ch": 2, "v": 2}, self.events)
        # The position display's lights, which have no button to press
        self.s.from_logic([0x90, 0x72, 0x7F])
        self.assertIn({"t": "led", "name": "beats", "ch": None, "v": 1}, self.events)
        self.assertEqual(self.s.client_event({"t": "btn", "name": "beats", "down": True}), [])

    def test_lcd(self):
        text = [ord(c) for c in "Bass"]
        self.s.from_logic(SYSEX_HEADER + [0x12, 56 + 7] + text + [0xF7])
        lines = self.s.snapshot()["lcd"]
        self.assertEqual(lines[1][7:11], "Bass")
        self.assertEqual(len(lines[0]), 56)

    def test_timecode(self):
        # "1" with a dot in the leftmost digit, "A" (0x01) in the rightmost
        self.s.from_logic([0xB0, 0x49, 0x31 | 0x40])
        self.s.from_logic([0xB0, 0x40, 0x01])
        self.assertEqual(self.s.snapshot()["tc"], "1.        A")

    def test_meter(self):
        self.s.from_logic([0xD0, 0x3C])
        self.assertEqual(self.s.meters[3], 12)
        self.s.from_logic([0xD0, 0x3E])   # overload: passed on, the level stays
        self.assertEqual(self.s.meters[3], 12)
        self.assertIn({"t": "over", "ch": 3}, self.events)
        self.events.clear()
        self.s.from_logic([0xD0, 0x3F])   # overload cleared by Logic: the page keeps its own
        self.assertEqual(self.events, [])

    def test_client_events(self):
        c = self.s.client_event
        self.assertEqual(c({"t": "btn", "name": "play", "down": True}), [[0x90, 0x5E, 0x7F]])
        self.assertEqual(c({"t": "btn", "name": "solo", "ch": 3, "down": False}), [[0x90, 0x0B, 0]])
        self.assertEqual(c({"t": "fader", "ch": 8, "v": 16383}), [[0xE8, 0x7F, 0x7F]])
        # Touching a fader whose position is unknown also asks Logic to resend its state,
        # at most every 2 seconds
        touch = c({"t": "touch", "ch": 0, "down": True})
        self.assertEqual(touch[0], [0x90, 0x68, 0x7F])
        self.assertEqual(touch[1][:6], [0xF0, 0, 0, 0x66, 0x14, 0x01])
        self.assertEqual(c({"t": "touch", "ch": 1, "down": True}), [[0x90, 0x69, 0x7F]])
        # The master is known now (set above), so no request
        self.s._last_refresh = 0
        self.assertEqual(c({"t": "touch", "ch": 8, "down": True}), [[0x90, 0x70, 0x7F]])
        self.assertEqual(c({"t": "vpot", "ch": 1, "d": -2}), [[0xB0, 0x11, 0x42]])
        self.assertEqual(c({"t": "jog", "d": 3}), [[0xB0, 0x3C, 0x03]])
        self.assertEqual(c({"t": "btn", "name": "nope", "down": True}), [])
        self.assertEqual(c({"t": "fader", "ch": 9, "v": 1}), [])
        self.assertEqual(c({"t": "fader", "ch": "0", "v": 1}), [])


class WebSocketTest(unittest.TestCase):
    def test_accept_key_rfc_example(self):
        self.assertEqual(accept_key("dGhlIHNhbXBsZSBub25jZQ=="), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=")

    def test_frame_lengths(self):
        self.assertEqual(encode_frame(1, b"hi")[:2], b"\x81\x02")
        self.assertEqual(encode_frame(1, b"x" * 200)[:4], b"\x81\x7e\x00\xc8")


if __name__ == "__main__":
    unittest.main()
