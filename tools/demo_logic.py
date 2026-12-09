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
        if BRIDGE:
            for msg in messages:
                touch_from_page(BRIDGE[0], self.index, msg)
                if SIM:
                    SIM[0].from_page(self.index, msg)
                held_display(BRIDGE[0], self.index, msg)


# Like Logic: while a view button is held its display shows "P_" (for Pan as well as
# Plug-in), "S_"...; the view's own name comes back on release.
HELD_LETTER = {0x28: "T", 0x29: "S", 0x2A: "P", 0x2B: "P", 0x2C: "E", 0x2D: "I"}
HELD = {}


def held_display(bridge, unit, msg):
    if unit or msg[0] != 0x90 or msg[1] not in HELD_LETTER:
        return
    if msg[2]:
        for number in HELD_LETTER:   # like Logic: the view's button lights up
            note(bridge, 0, number, number == msg[1])
        HELD["view"] = bridge.surface.snapshot()["assign"]
        assign_display(bridge, HELD_LETTER[msg[1]] + "_")
    elif "view" in HELD:
        bridge.loop.call_later(0.05, assign_display, bridge, HELD.pop("view"))


SIM = []   # the ChannelEq simulation, once the bridge exists

# Channel EQ as Logic lays it out on 8 Mackie units in EQ mode (as seen with Logic 11):
# gains and slopes, then frequencies, Qs, on/off. (short name, kind, value)
EQ_PARAMS = [
    ("LoCutS", "s", 12), ("LoShGa", "g", 0.0), ("Pea1Ga", "g", 2.5), ("Pea2Ga", "g", -3.0),
    ("Pea3Ga", "g", 0.0), ("Pea4Ga", "g", 4.0), ("HiShGa", "g", 2.0), ("HiCutS", "s", 24),
    ("LoCutF", "f", 40.0), ("LoShF", "f", 75.0), ("Peak1F", "f", 100.0), ("Peak2F", "f", 250.0),
    ("Peak3F", "f", 1040.0), ("Peak4F", "f", 2500.0), ("HiShF", "f", 7500.0), ("HiCutF", "f", 20000.0),
    ("LoCutQ", "q", 0.71), ("LoShQ", "q", 1.0), ("Peak1Q", "q", 0.6), ("Peak2Q", "q", 1.2),
    ("Peak3Q", "q", 0.41), ("Peak4Q", "q", 0.8), ("HiShQ", "q", 1.0), ("HiCutQ", "q", 0.71),
    ("LCO/Of", "on", True), ("LSO/Of", "on", False), ("Pe1On/", "on", True), ("Pe2On/", "on", True),
    ("Pe3On/", "on", True), ("Pe4On/", "on", True), ("HSO/Of", "on", True), ("HCO/Of", "on", False),
    ("AnOn/O", "x", "On"), ("AnlrMd", "x", "Peak"), ("AnlzrD", "x", "10dB/s"), ("AnlPos", "x", "Post Q"),
    ("AnlRes", "x", "Medium"), ("AnlTop", "x", "0 dB"), ("", "x", ""), ("Ga-QCo", "x", "On"),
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


# Plug-ins: each track's first insert ("P1"), and the selected track's (Lead Vx) eight.
FIRST_INSERT = {0: "Cha EQ", 1: "Comp", 3: "Cha EQ", 6: "Cha EQ"}
INSERTS = ["Cha EQ", "Comp", "", "", "", "", "", ""]
INSERTS_ON = [True, True, False, False, False, False, False, False]   # Logic shows "*" before each
COMP_PARAMS = [["Thresh", -20.0, "%.1f dB", 0.5], ["Ratio", 4.0, "%.1f:1", 0.1],
               ["Attack", 15.0, "%.1fms", 0.5], ["Releas", 50.0, "%.0fms", 5],
               ["Knee", 0.5, "%.1f", 0.1], ["MakeUp", 0.0, "%.1f dB", 0.5],
               ["Mix", 100.0, "%.0f%%", 1], ["Lookah", 0.0, "%.1fms", 0.5],
               ["OutLvl", 0.0, "%.1f dB", 0.5]]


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
        if msg[0] == 0x90 and msg[1] == 0x46:   # Shift, held or let go
            self.shift = bool(msg[2])
            return
        if msg[0] == 0x90 and msg[2]:
            note = msg[1]
            if note == 0x2C:      # EQ: first the multi-track view, then the selected track
                self.mode = "eq" if self.mode == "eq1" else "eq1"
                self.garbled = self.mode == "eq" and self.name_value
            elif note == 0x2B:    # Plug-in: every track's first insert, then the selected track's
                self.mode = "pl" if self.mode == "p1" else "p1"
            elif note == 0x2A:    # Pan
                self.mode = "pan"
            elif note in (0x28, 0x29, 0x2D):   # other views: the rest of the demo draws them
                self.mode = "other"
                return
            elif self.mode == "pl" and unit == 0 and 0x20 <= note <= 0x27 and getattr(self, "shift", False):
                if INSERTS[note - 0x20]:        # Shift + knob: switch that plug-in on or off
                    INSERTS_ON[note - 0x20] = not INSERTS_ON[note - 0x20]
            elif self.mode == "pl" and unit == 0 and 0x20 <= note <= 0x27:
                plugin = INSERTS[note - 0x20]   # a knob pressed: open that slot's plug-in
                if plugin == "Comp":
                    self.mode = "comp"
                elif plugin == "Cha EQ":
                    self.mode = "eq"
                else:
                    return
            elif note == 0x34:    # Name/Value
                self.name_value = not self.name_value
                self.garbled = False
            else:
                return
            self.drawn = list(self.values)
            self.draw()
        elif msg[0] == 0xB0 and 0x10 <= msg[1] <= 0x17 and self.mode in ("eq", "comp"):
            steps = msg[2] & 0x0F
            d = -steps if msg[2] & 0x40 else steps
            i = unit * 8 + msg[1] - 0x10
            if self.mode == "eq":
                self.turn(i, d)
            elif i < len(COMP_PARAMS):
                COMP_PARAMS[i][1] = round(COMP_PARAMS[i][1] + d * COMP_PARAMS[i][3], 2)
                self.draw()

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
        if self.mode == "other":
            return
        if self.mode in ("p1", "pl", "comp"):
            self.draw_plugins()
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
                    if ch == 7:
                        # Like Logic: on the last cell the long name ends the line and the
                        # value starts in the cell before ("     18" "400 Hz ").
                        i = self.touched[0]
                        full = ("%d Hz" % round(self.values[i])) if EQ_PARAMS[i][1] == "f" else values[ch]
                        line1 = line1[:35] + long.rjust(21)
                        line2 = line2[:42] + (" " * 5 + full).ljust(14)
                    else:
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


def _draw_plugins(self):
    """Logic's Plug-in view: every track's first insert ("P1"), the selected
    track's inserts ("PL", repeated on every unit, as Logic does), or the
    open plug-in's settings over the knobs."""
    header = 'Track 7 "Lead Vx"              Inserts         Page 1/1 '
    for unit in range(1 + EXTENDERS):
        if self.mode == "p1":
            g = unit * 8
            names = TRACKS[g:g + 8]
            line1 = "".join(n[:7].ljust(7) for n in names)
            line2 = "".join((("*" + FIRST_INSERT[g + ch]) if (g + ch) in FIRST_INSERT else
                             "--" if g + ch < len(TRACKS) else "-")[:7].ljust(7) for ch in range(8))
        elif self.mode == "pl":
            names = ["Ins%dPl" % (ch + 1) for ch in range(8)]
            values = [(("*" if on else "") + v) if v else "--" for v, on in zip(INSERTS, INSERTS_ON)]
            line1 = "".join(n.ljust(7) for n in names) if self.name_value else header
            line2 = "".join(v[:7].ljust(7) for v in (values if self.name_value else names))
        else:
            params = COMP_PARAMS[unit * 8:unit * 8 + 8]
            names = [p[0] for p in params]
            values = [p[2] % p[1] for p in params]
            if self.name_value:
                line1 = "".join(n.ljust(7) for n in names)
                line2 = "".join(v[:7].ljust(7) for v in values)
            else:
                line1 = header if unit == 0 else ""
                line2 = "".join(n.ljust(7) for n in names)
        lcd(self.bridge, unit, 0, line1.ljust(56)[:56])
        lcd(self.bridge, unit, 56, line2.ljust(56)[:56])
    text = "P1" if self.mode == "p1" else "PL"
    for i, code in enumerate([ord(text[0]), ord(text[1])]):
        self.bridge.handle_midi([0xB0, 0x4B - i, code], 0)


ChannelEq.draw_plugins = _draw_plugins

BRIDGE = []        # the running bridge, once it exists
FADER_TOUCH = 0x68 # 0x68-0x6F strips, 0x70 master
TOUCHED = {}       # unit -> touched channel (8 = master)


def level_text(value):
    """Rough dB for a fader position, written the way Logic does ("-8,1 dB")."""
    if value <= 0:
        return "-inf"
    return ("%+.1f dB" % (6 + 40 * math.log10(value / 16383.0))).replace(".", ",").replace("+0,0", "0,0")


SEND_VIEW = {"on": False, "held": False, "slot": 1, "param": 1}
SEND_PARAMS = ["Destination", "Level", "Position", "Mute"]


def assign_display(bridge, text):
    for i, c in enumerate(text[:2]):
        bridge.handle_midi([0xB0, 0x4B - i, ord(c)], 0)


# Each track's sends: send number -> [destination, level in dB]
SENDS = {1: {1: ["Bus 1", -12.0]}, 4: {2: ["Bus 2", -6.0]},
         6: {1: ["Bus 1", -8.0], 2: ["Bus 2", -20.0]}, 7: {1: ["Bus 1", -15.0]}}
PAN_VALUE = "0".ljust(7)   # Logic's Pan view shows each pan's value ("Pan" is Name/Value mode)
BUSES = ["--"] + ["Bus %d" % n for n in range(1, 9)]
PROPOSED = {}      # strip number -> destination shown but not confirmed yet


def send_text(g):
    """What Logic shows under a track's name in the Send view."""
    view = SEND_VIEW
    send = SENDS.get(g, {}).get(view["slot"])
    if view.get("names"):
        # Name/Value: the knobs' names instead of their values.
        return "Sen%d%s" % (view["slot"], ["De", "Le", "Po", "Mu"][view["param"]])
    if view["param"] == 0:
        return send[0] if send else "--"
    if view["param"] == 1:
        return ("%+.1fdB" % send[1]).replace(".", ",") if send else ""
    return ""


def send_display(bridge):
    for unit in range(1 + EXTENDERS):
        cells = [send_text(unit * 8 + ch)[:7].ljust(7) for ch in range(8)]
        lcd(bridge, unit, 56, "".join(cells))
        for ch in range(8):
            # Like Logic: the knob's ring shows the send's level (nothing without a send).
            send = SENDS.get(unit * 8 + ch, {}).get(SEND_VIEW["slot"])
            pos = max(1, min(11, int(round((send[1] + 60) / 66.0 * 10)) + 1)) if send else 0
            bridge.handle_midi([0xB0, 0x30 + ch, (0x20 | pos) if pos else 0], unit)


def send_view_key(bridge, number):
    """Like Logic's Send view: Send shows "S1" and each track's send under its
    name; cursor up/down pick the send. Holding Send and pressing a knob picks
    what the knobs change (Dest, Level, Pos, Mute), and Logic names it."""
    view = SEND_VIEW
    if number == 0x34:
        if view["on"]:
            view["names"] = not view.get("names")
            send_display(bridge)
        return
    if number == 0x29:
        view["on"] = True
    elif 0x28 <= number <= 0x2D:
        if view["on"]:
            view["on"] = False
            for unit in range(1 + EXTENDERS):
                unit_display(bridge, unit)
        assign_display(bridge, {0x28: "TR", 0x2A: "PN", 0x2B: "PL", 0x2C: "EQ", 0x2D: "IN"}[number])
        return
    elif view["on"] and view["held"] and 0x20 <= number <= 0x23:
        view["param"] = number - 0x20      # a knob pressed under Logic's Send menu
    elif not view["on"] or number not in (0x60, 0x61):
        return
    if number == 0x60:
        view["slot"] = max(1, view["slot"] - 1)
    elif number == 0x61:
        view["slot"] = min(8, view["slot"] + 1)
    assign_display(bridge, "S%d" % view["slot"])
    send_display(bridge)
    if number not in (0x60, 0x61):
        text = "Send %d Parameter: Send %d %s" % (view["slot"], view["slot"], SEND_PARAMS[view["param"]])
        lcd(bridge, 0, 14, text.ljust(42)[:42])
        bridge.loop.call_later(0.6, restore_names, bridge, 0)


def confirm_dest(bridge, g):
    """A knob pressed in the Send view: the proposed destination is applied."""
    dest = PROPOSED.pop(g, None)
    if dest is None:
        return
    sends = SENDS.setdefault(g, {})
    slot = SEND_VIEW["slot"]
    if dest == "--":
        sends.pop(slot, None)
    else:
        sends.setdefault(slot, [dest, -30.0])[0] = dest
    send_display(bridge)


SEND_MENU = "Dest   Level  Pos    Mute   CStrip CStr2  Ds/LvM Ds/LvC "


def send_menu(bridge, held):
    """Like Logic: while Send is held its menu replaces the strips' text; after
    release the strips come back, the first unit a little late."""
    if held:
        for unit in range(1 + EXTENDERS):
            lcd(bridge, unit, 0, " " * 56)
            lcd(bridge, unit, 56, SEND_MENU)
        return
    for unit in range(1 + EXTENDERS):
        delay = 0.5 if unit == 0 else 0.05
        bridge.loop.call_later(delay, restore_names, bridge, unit)
        bridge.loop.call_later(delay, send_display, bridge)


def restore_names(bridge, unit):
    names = TRACKS[unit * 8:unit * 8 + 8]
    lcd(bridge, unit, 0, "".join(n[:7].ljust(7) for n in names).ljust(56))


def send_knob(bridge, unit, ch, steps):
    """A knob turned in the Send view: like Logic, the destination or level
    changes, and "Send 1" with the destination shows over the strip."""
    view = SEND_VIEW
    g = unit * 8 + ch
    slot = view["slot"]
    sends = SENDS.setdefault(g, {})
    if view["param"] == 0:
        # Like Logic, a new destination is only proposed until the knob is pressed.
        dest = PROPOSED.get(g, sends[slot][0] if slot in sends else "--")
        dest = BUSES[max(0, min(len(BUSES) - 1, BUSES.index(dest) + steps))]
        PROPOSED[g] = dest
        value = dest
    elif view["param"] == 1 and slot in sends:
        sends[slot][1] = max(-60.0, min(6.0, sends[slot][1] + steps * 0.5))
        value = ("%+.1f dB" % sends[slot][1]).replace(".", ",")
    else:
        return
    names = TRACKS[unit * 8:unit * 8 + 8]
    cells = [n[:7].ljust(7) for n in names] + [" " * 7] * (8 - len(names))
    label = ("Send %d  %s" % (slot, sends[slot][0] if slot in sends else "--")).ljust(21)[:21]
    line1 = "".join(cells)
    line1 = (line1[:ch * 7] + label + line1[ch * 7 + 21:])[:56]
    send_display(bridge)
    lcd(bridge, unit, 0, line1)
    lcd(bridge, unit, 56 + ch * 7, value.ljust(14)[:14])
    # Then the names come back, and the values a moment later (as in Logic).
    bridge.loop.call_later(0.6, restore_names, bridge, unit)
    bridge.loop.call_later(0.7, send_display, bridge)


def touch_from_page(bridge, unit, msg):
    """Like Logic: while a fader is touched, "Volume" replaces its name, its level
    goes near its value (starting a character early), and the strip to its right
    is blanked. The master has no display: Logic uses the last strip of unit 0."""
    if unit == 0 and msg[0] == 0x90 and msg[1] == 0x29:
        SEND_VIEW["held"] = bool(msg[2])
        if SEND_VIEW["on"]:
            send_menu(bridge, bool(msg[2]))
    if unit == 0 and msg[0] == 0x90 and msg[2]:
        send_view_key(bridge, msg[1])
    if (SEND_VIEW["on"] and not SEND_VIEW["held"] and msg[0] == 0x90 and msg[2]
            and 0x20 <= msg[1] <= 0x27):
        confirm_dest(bridge, unit * 8 + msg[1] - 0x20)
    if SEND_VIEW["on"] and msg[0] == 0xB0 and 0x10 <= msg[1] <= 0x17:
        steps = -(msg[2] & 0x0F) if msg[2] & 0x40 else msg[2] & 0x0F
        send_knob(bridge, unit, msg[1] - 0x10, steps)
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
        cells2 = [PAN_VALUE for _ in names] + [" " * 7] * (8 - len(names))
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
    lcd(bridge, unit, 56, "".join(PAN_VALUE for _ in names).ljust(56) if names else "   -   " * 8)
    for ch in range(8):
        g = unit * 8 + ch
        pos = PANS[g] if g < len(TRACKS) else 0
        bridge.handle_midi([0xB0, 0x30 + ch, (0x10 | pos | (0x40 if pos == 6 else 0)) if pos else 0], unit)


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
            line2 = "".join(PAN_VALUE for _ in names).ljust(56)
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
    for unit in range(1, 1 + EXTENDERS):
        bridge.handle_midi([0xE8, 0, 0], unit)   # like Logic: extenders get a master at 0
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
    parser.add_argument("--full", action="store_true",
                        help="a track on every strip, as in a project with more tracks than strips")
    parser.add_argument("--pairing", action="store_true",
                        help="ask devices for a pairing code (paired devices are forgotten on exit)")
    parser.add_argument("--eq", action="store_true",
                        help="start in the simulated Channel EQ of the selected track")
    args = parser.parse_args()
    if args.no_tracks:
        del TRACKS[:]
    if args.full:
        n = 8 * (1 + EXTENDERS)
        TRACKS.extend("Trk %d" % (i + 1) for i in range(len(TRACKS), n))
        FADERS.extend([10000] * (n - len(FADERS)))
        PANS.extend([6] * (n - len(PANS)))
    pairing = None
    if args.pairing:
        store = os.path.join(tempfile.mkdtemp(prefix="legacy-remote-demo-"), "devices.json")
        pairing = Pairing(store, log=print)
    bridge = Bridge(os.path.join(ROOT, "web"), NoMidi, log=lambda *a: None, extenders=EXTENDERS,
                    pairing=pairing)
    await bridge.start("0.0.0.0", args.port)
    setup(bridge)
    BRIDGE.append(bridge)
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
