"""Run the bridge with a simulated Logic session: no Logic and no MIDI needed.

Useful for trying the page, working on it on any computer, and taking the
screenshots in the docs. Everything the page sends is ignored.

    python3 tools/demo_logic.py            # then open http://localhost:8799
    python3 tools/demo_logic.py --port 9000
    python3 tools/demo_logic.py --no-tracks   # strips past the last track, as Logic shows them
    python3 tools/demo_logic.py --pairing     # ask for a pairing code, as the real bridge does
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
        if BRIDGE:
            for msg in messages:
                touch_from_page(BRIDGE[0], self.index, msg)


BRIDGE = []        # the running bridge, once it exists
FADER_TOUCH = 0x68 # 0x68-0x6F strips, 0x70 master
TOUCHED = {}       # unit -> touched channel (8 = master)


def level_text(value):
    """Rough dB for a fader position, written the way Logic does ("-8,1 dB")."""
    if value <= 0:
        return "-inf"
    return ("%+.1f dB" % (6 + 40 * math.log10(value / 16383.0))).replace(".", ",").replace("+0,0", "0,0")


def touch_from_page(bridge, unit, msg):
    """Like Logic: while a fader is touched, "Volume" replaces its name, its level
    goes near its value (starting a character early), and the strip to its right
    is blanked. The master has no display: Logic uses the last strip of unit 0."""
    if msg[0] == 0x90 and FADER_TOUCH <= msg[1] <= FADER_TOUCH + 8:
        if msg[2]:
            TOUCHED[unit] = msg[1] - FADER_TOUCH
        else:
            TOUCHED.pop(unit, None)
            bridge.loop.call_later(0.3, unit_display, bridge, unit)
        return
    if msg[0] & 0xF0 == 0xE0 and TOUCHED.get(unit) == msg[0] & 0x0F:
        ch = msg[0] & 0x0F
        cell = min(ch, 7)
        names = TRACKS[unit * 8:unit * 8 + 8]
        cells1 = [n[:7].ljust(7) for n in names] + [" " * 7] * (8 - len(names))
        cells2 = ["Pan".ljust(7) for _ in names] + [" " * 7] * (8 - len(names))
        cells1[cell] = "Volume "
        cells2[cell] = " " * 7
        blank = cell - 1 if cell == 7 else cell + 1   # the last strip uses the one before
        if 0 <= blank < 8:
            cells1[blank] = cells2[blank] = " " * 7
        line1 = "".join(cells1)
        start = cell * 7 - (1 if cell == 7 else 0)   # the last one starts a character early
        line2 = "".join(cells2)
        text = level_text(msg[1] | (msg[2] << 7))
        line2 = line2[:start] + text + line2[start + len(text):]
        lcd(bridge, unit, 0, line1.ljust(56)[:56])
        lcd(bridge, unit, 56, line2.ljust(56)[:56])


def unit_display(bridge, unit):
    if unit in TOUCHED:
        return
    names = TRACKS[unit * 8:unit * 8 + 8]
    lcd(bridge, unit, 0, "".join(n[:7].ljust(7) for n in names).ljust(56))
    lcd(bridge, unit, 56, "".join("Pan".ljust(7) for _ in names).ljust(56) if names else "   -   " * 8)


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
    BRIDGE.append(bridge)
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
