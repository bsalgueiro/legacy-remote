"""Run the bridge with a simulated Logic session: no Logic and no MIDI needed.

Useful for trying the page, working on it on any computer, and taking the
screenshots in the docs. Apart from the simulated Channel EQ below, everything the
page sends is ignored.

    python3 tools/demo_logic.py            # then open http://localhost:8799
    python3 tools/demo_logic.py --port 9000
    python3 tools/demo_logic.py --no-tracks   # strips past the last track, as Logic shows them
    python3 tools/demo_logic.py --pairing     # ask for a pairing code, as the real bridge does

Press EQ twice on the page for a simulated Channel EQ (Name/Value shows its
values, V-Pots change them roughly the way Logic does), and Pan to go back.
--eq starts there.
"""

import argparse
import asyncio
import math
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "bridge"))

from legacy_remote.pairing import Pairing, format_code  # noqa: E402
from legacy_remote.server import Bridge  # noqa: E402

TRACKS = ["Kick", "Snare", "OH", "Bass", "Keys", "Piano", "Lead Vx", "BV",
          "Gtr L", "Gtr R", "Strings", "Pad", "Reverb", "Delay"]
FADERS = [11800, 11200, 10400, 12100, 10800, 9900, 12443, 10200,
          11000, 11000, 9600, 10300, 8800, 8200]
PANS = [6, 5, 6, 6, 4, 8, 6, 7, 2, 10, 6, 6, 6, 6]     # V-Pot ring position, 6 = centre
MASTER = 12443                                         # 0 dB
EXTENDERS = 7


class NoMidi(object):
    def __init__(self, index, on_message):
        self.index = index

    def send(self, messages):
        if SIM:
            for msg in messages:
                SIM[0].from_page(self.index, msg)


SIM = []   # the ChannelEq simulation, once the bridge exists

# Channel EQ as Logic lays it out on 8 Mackie units in EQ mode: (short name, kind, value)
EQ_PARAMS = [
    ("LoCutF", "f", 40.0), ("LoCutS", "s", 12), ("LoCutQ", "q", 0.71), ("LCO/Of", "on", True),
    ("LoShF", "f", 75.0), ("LoShGa", "g", 0.0), ("LoShQ", "q", 1.0), ("LSO/Of", "on", False),
    ("Peak1F", "f", 100.0), ("Pea1Ga", "g", 2.5), ("Peak1Q", "q", 0.6), ("Pe1On/", "on", True),
    ("Peak2F", "f", 250.0), ("Pea2Ga", "g", -3.0), ("Peak2Q", "q", 1.2), ("Pe2On/", "on", True),
    ("Peak3F", "f", 1040.0), ("Pea3Ga", "g", 0.0), ("Peak3Q", "q", 0.41), ("Pe3On/", "on", True),
    ("Peak4F", "f", 2500.0), ("Pea4Ga", "g", 4.0), ("Peak4Q", "q", 0.8), ("Pe4On/", "on", True),
    ("HiShF", "f", 7500.0), ("HiShGa", "g", 2.0), ("HiShQ", "q", 1.0), ("HSO/Of", "on", True),
    ("HiCutF", "f", 20000.0), ("HiCutS", "s", 24), ("HiCutQ", "q", 0.71), ("HCO/Of", "on", False),
    ("AnOn/O", "x", "On"), ("AnlRes", "x", "Medium"), ("AnlTop", "x", "0 dB"), ("MasGai", "x", "0.0 dB"),
    ("", "x", ""), ("AnlPos", "x", "Post Q"), ("AnlrMd", "x", "Peak"), ("", "x", ""),
]
LONG_NAMES = {"f": "Frequency", "g": "Gain", "q": "Q-Factor", "s": "Slope", "on": "On/Off"}
SLOPES = [6, 12, 18, 24, 36, 48]


def eq_text(kind, v):
    if kind == "f":
        if v < 100:
            return "%.1fHz" % v
        if v < 1000:
            return "%d Hz" % round(v)
        if v < 10000:
            return "%dHz" % round(v)
        return "%d" % round(v)
    if kind == "g":
        text = "%+.1f dB" % v if abs(v) >= 0.05 else "0.0 dB"
        return text if len(text) <= 7 else text.replace(" ", "")[:7]
    if kind == "q":
        return "%.2f" % v
    if kind == "s":
        return str(v)
    if kind == "on":
        return "On" if v else "Off"
    return v


class ChannelEq(object):
    """Just enough of Logic's EQ mode to try the page's EQ graph, quirks included:

    - after a turn the cell shows the live value with the long name for a second,
      then the value from the last full redraw (until Name/Value is pressed);
    - entering EQ with Name/Value on shows the first unit's text on every unit.
    """

    def __init__(self, bridge):
        self.bridge = bridge
        self.mode = "pan"
        self.name_value = False
        self.garbled = False
        self.values = [p[2] for p in EQ_PARAMS]
        self.drawn = list(self.values)    # what a full redraw last showed
        self.touched = None      # (index, until): Logic shows the long name while turning
        bridge.loop.call_later(0.2, self._tick)

    def from_page(self, unit, msg):
        if msg[0] == 0x90 and msg[2]:
            note = msg[1]
            if note == 0x2C:      # EQ: first the multi-track view, then the selected track
                self.mode = "eq" if self.mode == "eq1" else "eq1"
                self.garbled = self.mode == "eq" and self.name_value
            elif note == 0x2A:    # Pan
                self.mode = "pan"
            elif note == 0x34:    # Name/Value
                self.name_value = not self.name_value
                self.garbled = False
            else:
                return
            self.drawn = list(self.values)
            self.draw()
        elif msg[0] == 0xB0 and 0x10 <= msg[1] <= 0x17 and self.mode == "eq":
            steps = msg[2] & 0x0F
            d = -steps if msg[2] & 0x40 else steps
            self.turn(unit * 8 + msg[1] - 0x10, d)

    def turn(self, i, d):
        if i >= len(EQ_PARAMS):
            return
        name, kind, _ = EQ_PARAMS[i]
        v = self.values[i]
        fast = 1.0 if abs(d) == 1 else 1.15    # like Logic: faster turns go further
        if kind == "f":
            v = min(20000.0, max(20.0, v * 1.08 ** (d * fast)))
        elif kind == "g":
            v = min(24.0, max(-24.0, round((v + 0.3 * d * fast) * 10) / 10))
        elif kind == "q":
            v = min(100.0, max(0.1, v * 1.1 ** d))
        elif kind == "s":
            v = SLOPES[min(len(SLOPES) - 1, max(0, SLOPES.index(v) + (1 if d > 0 else -1)))]
        elif kind == "on":
            v = d > 0
        else:
            return
        self.values[i] = v
        self.touched = (i, self.bridge.loop.time() + 1.0)
        self.draw()

    def _tick(self):
        if self.touched and self.bridge.loop.time() > self.touched[1]:
            self.touched = None
            self.draw()
        self.bridge.loop.call_later(0.2, self._tick)

    def draw(self):
        if self.mode == "pan":
            setup(self.bridge)
            return
        for unit in range(1 + EXTENDERS):
            names, values = [], []
            for ch in range(8):
                i = unit * 8 + ch
                if i < len(EQ_PARAMS):
                    names.append(EQ_PARAMS[i][0])
                    live = self.touched and self.touched[0] == i
                    values.append(eq_text(EQ_PARAMS[i][1], (self.values if live else self.drawn)[i]))
                else:
                    names.append("")
                    values.append("")
            if self.mode == "eq1":
                g = unit * 8
                line1 = "".join(n[:7].ljust(7) for n in TRACKS[g:g + 8]).ljust(56)
                line2 = "".join(("LoCutF" if g + ch < len(TRACKS) else "-").ljust(7) for ch in range(8))
            elif self.name_value:
                line1 = "".join(n.ljust(7) for n in names)
                line2 = "".join(v[:7].ljust(7) for v in values)
                if self.touched and self.touched[0] // 8 == unit:
                    ch = self.touched[0] % 8
                    long = ("%s %s" % (names[ch][:-2], LONG_NAMES[EQ_PARAMS[self.touched[0]][1]]))[:14]
                    line1 = (line1[:ch * 7] + long.ljust(14) + line1[ch * 7 + 14:])[:56]
                    line2 = line2[:ch * 7 + 7] + " " * 7 + line2[ch * 7 + 14:]
            else:
                line1 = 'Track 7 "Lead Vx"                EQs           Page 1/1 '
                line2 = "".join(n.ljust(7) for n in names)
            if self.garbled and unit:
                continue    # Logic's bug: every unit keeps showing unit 0's text
            if self.garbled:
                for other in range(1, 1 + EXTENDERS):
                    lcd(self.bridge, other, 0, line1.ljust(56)[:56])
                    lcd(self.bridge, other, 56, line2.ljust(56)[:56])
            lcd(self.bridge, unit, 0, line1.ljust(56)[:56])
            lcd(self.bridge, unit, 56, line2.ljust(56)[:56])
        text = "E1" if self.mode == "eq1" else "EQ"
        for i, code in enumerate([ord(text[0]), ord(text[1])]):
            self.bridge.handle_midi([0xB0, 0x4B - i, code], 0)

    def close(self):
        pass


def header(unit):
    return [0xF0, 0x00, 0x00, 0x66, 0x14 if unit == 0 else 0x15]


def lcd(bridge, unit, offset, text):
    bridge.handle_midi(header(unit) + [0x12, offset] + [ord(c) for c in text] + [0xF7], unit)


def note(bridge, unit, number, on=True):
    bridge.handle_midi([0x90, number, 0x7F if on else 0x00], unit)


def setup(bridge):
    for unit in range(1 + EXTENDERS):
        names = TRACKS[unit * 8:unit * 8 + 8]
        line1 = "".join(n[:7].ljust(7) for n in names).ljust(56)
        if TRACKS:
            line2 = "".join("Pan".ljust(7) for _ in names).ljust(56)
        else:
            line2 = "   -   " * 8    # what Logic shows on strips without a track
        lcd(bridge, unit, 0, line1)
        lcd(bridge, unit, 56, line2)
        for ch in range(8):
            g = unit * 8 + ch
            value = FADERS[g] if g < len(TRACKS) else 0
            bridge.handle_midi([0xE0 | ch, value & 0x7F, value >> 7], unit)
            if g < len(TRACKS):
                pos = PANS[g]
                bridge.handle_midi([0xB0, 0x30 + ch, 0x10 | pos | (0x40 if pos == 6 else 0)], unit)
    bridge.handle_midi([0xE8, MASTER & 0x7F, MASTER >> 7], 0)
    note(bridge, 0, 0x5E)          # Play
    note(bridge, 0, 0x2A)          # Pan assignment
    note(bridge, 0, 0x00 + 6)      # Lead Vx record armed
    note(bridge, 0, 0x18 + 6)      # Lead Vx selected
    note(bridge, 0, 0x08 + 1)      # Snare solo
    note(bridge, 1, 0x10 + 3)      # Pad muted
    for i, code in enumerate([ord("P"), ord("N")]):   # assignment display "PN"
        bridge.handle_midi([0xB0, 0x4B - i, code], 0)


def timecode(bridge, t):
    bar = 17 + int(t / 2)
    beat = int(t * 2) % 4 + 1
    sub = int(t * 8) % 4 + 1
    ticks = int(t * 240) % 240
    digits = "%3d%2d%2d%3d" % (bar, beat, sub, ticks)
    dots = {2, 4, 6}
    for i, char in enumerate(digits):
        bridge.handle_midi([0xB0, 0x49 - i, ord(char) | (0x40 if i in dots else 0)], 0)


def meters(bridge, t):
    for g in range(len(TRACKS)):
        unit, ch = divmod(g, 8)
        if g == 11:   # muted
            continue
        level = int(7 + 4 * abs(math.sin(t * 2.3 + g * 0.9)))
        bridge.handle_midi([0xD0, (ch << 4) | level], unit)


async def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", type=int, default=8799)
    parser.add_argument("--no-tracks", action="store_true",
                        help="show strips without tracks, as when the page points past the last track")
    parser.add_argument("--pairing", action="store_true",
                        help="ask devices for a pairing code (paired devices are forgotten on exit)")
    parser.add_argument("--eq", action="store_true",
                        help="start in the simulated Channel EQ of the selected track")
    args = parser.parse_args()
    if args.no_tracks:
        del TRACKS[:]
    pairing = None
    if args.pairing:
        store = os.path.join(tempfile.mkdtemp(prefix="legacy-remote-demo-"), "devices.json")
        pairing = Pairing(store, log=print)
    bridge = Bridge(os.path.join(ROOT, "web"), NoMidi, log=lambda *a: None, extenders=EXTENDERS,
                    pairing=pairing)
    await bridge.start("0.0.0.0", args.port)
    setup(bridge)
    SIM.append(ChannelEq(bridge))
    if args.eq:
        SIM[0].mode = "eq"
        SIM[0].draw()
    print("Demo running: open http://localhost:%d  (Ctrl+C to stop)" % args.port)
    if pairing:
        print("Pairing code: %s" % format_code(pairing.code))
    loop = asyncio.get_event_loop()
    start = loop.time()
    while True:
        t = loop.time() - start
        timecode(bridge, t)
        meters(bridge, t)
        await asyncio.sleep(0.1)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
