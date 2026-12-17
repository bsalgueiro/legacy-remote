"""Run the bridge with a simulated Logic session: no Logic and no MIDI needed.

Useful for trying the page, working on it on any computer, and taking the
screenshots in the docs. Apart from the simulated Channel EQ below, everything the
page sends is ignored.

    python3 tools/demo_logic.py            # then open http://localhost:8799
    python3 tools/demo_logic.py --port 9000
    python3 tools/demo_logic.py --no-tracks   # strips past the last track, as Logic shows them
    python3 tools/demo_logic.py --pairing     # ask for a pairing code, as the real bridge does
    python3 tools/demo_logic.py --dark-centre # centred pans' rings not sent at the start
    python3 tools/demo_logic.py --name-value  # start with Name/Value on (slot labels in "P1")

Press EQ twice on the page for a simulated Channel EQ (Name/Value shows its
values, V-Pots change them roughly the way Logic does), and Pan to go back.
--eq starts there. Open the Compressor in the Plug-ins view (Lead Vx, insert 2) for a
simulated Compressor; --comp starts there. Inserts 4, 5, 6 and 8 are a Noise Gate, DeEsser 2,
Gain and an Adaptive Limiter (--gate, --deess, --gain, --limit).
"""

import argparse
import asyncio
import math
import os
import random
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "bridge"))

from legacy_remote.errors import MultipleTempos  # noqa: E402
from legacy_remote.pairing import Pairing, format_code  # noqa: E402
from legacy_remote.server import Bridge  # noqa: E402

# Logic shows a track name in 6 characters, leaving the last of each cell blank (the bridge
# tells names from alerts that way): "Lead Vx" shows as "Lead V".
TRACKS = ["Kick", "Snare", "OH", "Bass", "Keys", "Piano", "Lead Vx", "BV",
          "Gtr L", "Gtr R", "Strings", "Pad", "Reverb", "Delay"]
FADERS = [11800, 11200, 10400, 12100, 10800, 9900, 12443, 10200,
          11000, 11000, 9600, 10300, 8800, 8200]
PANS = [6, 6, 6, 6, 4, 8, 6, 7, 2, 10, 6, 6, 6, 6]     # V-Pot ring position, 6 = centre
MASTER = 12443                                         # 0 dB
EXTENDERS = 7
DARK_CENTRE = [False]   # like Logic after the app restarts: centred pans' rings aren't sent


class NoMidi(object):
    def __init__(self, index, on_message):
        self.index = index

    def send(self, messages):
        if BRIDGE and LAG[0]:
            # Like a slow network or a busy Mac: Logic sees the page's messages late.
            BRIDGE[0].loop.call_later(LAG[0], self.handle, list(messages))
        else:
            self.handle(messages)

    def handle(self, messages):
        if BRIDGE:
            for msg in messages:
                touch_from_page(BRIDGE[0], self.index, msg)
                if SIM:
                    SIM[0].from_page(self.index, msg)
                held_display(BRIDGE[0], self.index, msg)
                track_view(BRIDGE[0], self.index, msg)
                mute_solo(BRIDGE[0], self.index, msg)
                transport(BRIDGE[0], self.index, msg)
                jog(BRIDGE[0], self.index, msg)
                automation(BRIDGE[0], self.index, msg)


# Like Logic: while a view button is held its display shows "P_" (for Pan as well as
# Plug-in), "S_"...; the view's own name comes back on release.
HELD_LETTER = {0x29: "S", 0x2A: "P", 0x2B: "P", 0x2C: "E", 0x2D: "I"}
MUTED, SOLOED, OPTION = {11}, {1}, [False]
FLASH = [0]
SOLO_TEXT = [0]


TRANSPORT_ON = {0x5E}     # Play, as set up at the start
POSITION = [32.0]         # the playhead, in seconds from bar 1 (120 BPM, 4/4: 2 s a bar): bar 17
LAST_JOG = [0.0]          # when the jog wheel last moved (Logic speeds up a fast wheel)


def jog(bridge, unit, msg):
    """The jog wheel moves the playhead to the start of a bar, as in Logic 11 (measured): one
    bar for 1-4 ticks, two for 5-8, three for 9-12, four for 13-15, back to the start of the
    bar it's in first; messages less than 0.1 s apart go twice as far. Never before bar 1."""
    if msg[0] != 0xB0 or msg[1] != 0x3C or unit != 0:
        return
    steps = msg[2] & 0x0F
    if not steps:
        return
    bars = (steps + 3) // 4
    if time.monotonic() - LAST_JOG[0] < 0.1:
        bars *= 2
    LAST_JOG[0] = time.monotonic()
    start = int(POSITION[0] / 2 + 1e-6)          # the bar it's in (from 0)
    inside = POSITION[0] - start * 2 > 1e-6
    if msg[2] & 0x40:
        start -= bars - 1 if inside else bars
    else:
        start += bars
    POSITION[0] = max(0, start) * 2.0
    timecode(bridge, POSITION[0])


def transport(bridge, unit, msg):
    """Like Logic, light the transport: Cycle and Click switch on and off, Play stays lit
    until Stop, and Record goes on and off (Stop ends it too)."""
    if msg[0] != 0x90 or not msg[2] or unit != 0:
        return
    button = msg[1]
    if button in (0x56, 0x59, 0x5F):        # Cycle, Click, Record
        changed = {button: button not in TRANSPORT_ON}
    elif button == 0x5E:                     # Play
        changed = {0x5E: True}
    elif button == 0x5D:                     # Stop (twice: to the start, as |◀ does)
        if 0x5E not in TRANSPORT_ON:
            POSITION[0] = 0.0
            timecode(bridge, POSITION[0])
        changed = {0x5E: False, 0x5F: False}
    else:
        return
    for number, on in changed.items():
        (TRANSPORT_ON.add if on else TRANSPORT_ON.discard)(number)
        note(bridge, 0, number, on)


# Each track's automation mode. The buttons light for the selected track's: Read/Off for
# Read, none for Off. With Option a mode is for every track (Apple's guide to Mackie Control).
AUTO_MODES = {"read": 0x4A, "write": 0x4B, "touch": 0x4D, "latch": 0x4E}
AUTOMATION = {3: "read", 5: "touch", 6: "latch"}


def light_automation(bridge):
    mode = AUTOMATION.get(SELECTED[0], "off")
    for name, number in AUTO_MODES.items():
        note(bridge, 0, number, name == mode)


def automation(bridge, unit, msg):
    if msg[0] != 0x90 or not msg[2]:
        return
    if 0x18 <= msg[1] <= 0x1F:          # another track selected (see touch_from_page)
        light_automation(bridge)
        return
    if unit or msg[1] not in AUTO_MODES.values():
        return
    wanted = [name for name, number in AUTO_MODES.items() if number == msg[1]][0]
    if wanted == "read":    # Read/Off: between Read and Off, and to Read from the others
        wanted = "off" if AUTOMATION.get(SELECTED[0], "off") == "read" else "read"
    for track in (range(len(TRACKS)) if OPTION[0] else [SELECTED[0]]):
        AUTOMATION[track] = wanted
    light_automation(bridge)


def mute_solo(bridge, unit, msg):
    """MUTE and SOLO. With Option: every track like the one pressed. While a track is soloed
    the others' MUTE lights flash (seen in a recording)."""
    if msg[0] != 0x90:
        return
    if msg[1] == 0x47:
        OPTION[0] = bool(msg[2])
    if not msg[2] or not 0x08 <= msg[1] <= 0x17 or SEND_VIEW.get("one"):
        return
    group, g = (SOLOED if msg[1] < 0x10 else MUTED), unit * 8 + msg[1] % 8
    if g >= len(TRACKS):
        return
    on = g not in group
    for track in (range(len(TRACKS)) if OPTION[0] else [g]):
        (group.add if on else group.discard)(track)
    FLASH[0] += 1
    flash(bridge, FLASH[0], True)
    if msg[1] < 0x10:      # as recorded: over this name and the next one, for two seconds
        at = min(g % 8, 6) * 7
        lcd(bridge, unit, at, "Solo".ljust(14))
        lcd(bridge, unit, 56 + g % 8 * 7, ("Soloed" if on else "--").ljust(7))
        SOLO_TEXT[0] += 1
        turn = SOLO_TEXT[0]

        def back():
            if turn == SOLO_TEXT[0]:
                for u in range((len(TRACKS) + 7) // 8):
                    names = TRACKS[u * 8:u * 8 + 8]
                    lcd(bridge, u, 0, "".join(n[:6].ljust(7) for n in names).ljust(56))
                    lcd(bridge, u, 56, "".join(PAN_VALUE for _ in names).ljust(56))
        bridge.loop.call_later(2.0, back)


def flash(bridge, turn, on):
    if turn != FLASH[0]:
        return
    for g in range(len(TRACKS)):
        note(bridge, g // 8, 0x08 + g % 8, g in SOLOED)
        note(bridge, g // 8, 0x10 + g % 8, g in MUTED or (on and bool(SOLOED) and g not in SOLOED))
    if SOLOED:
        bridge.loop.call_later(0.4, flash, bridge, turn, not on)


HELD = {}
TRACK_MENU = "Volume Pan    TrkFmt Input  Output Auto   DisplP Setup  "
INPUTS = {0: "--", 1: "--", 11: "Bus 12", 12: "Bus 1", 13: "Bus 2"}


def track_view(bridge, unit, msg):
    """Holding Track shows its menu; its Input item, every track's input (as recorded)."""
    if unit or msg[0] != 0x90:
        return
    if msg[1] == 0x28 and msg[2]:
        HELD["track"] = True
        bridge.loop.call_later(0.04, track_menu, bridge)
    elif msg[1] == 0x28:
        HELD.pop("track", None)
    elif msg[1] == 0x23 and msg[2] and HELD.get("track") and bridge.loop.time() - HELD.get("menu", 1e9) > 0.08:
        # (Right after the menu appears, Logic doesn't take a press yet.)
        bridge.loop.call_later(0.04, track_inputs, bridge)


def track_menu(bridge):
    HELD["menu"] = bridge.loop.time()
    assign_display(bridge, "C_")
    for unit in range(1 + EXTENDERS):
        lcd(bridge, unit, 0, " " * 56)
        lcd(bridge, unit, 56, TRACK_MENU)


def track_inputs(bridge):
    assign_display(bridge, "CS")
    for unit in range(1 + EXTENDERS):
        g = unit * 8
        lcd(bridge, unit, 0, "".join(n[:6].ljust(7) for n in TRACKS[g:g + 8]).ljust(56))
        lcd(bridge, unit, 56, "".join(INPUTS.get(g + ch, "").ljust(7) for ch in range(8)))
    lcd(bridge, 0, 21, "Channel Strip parameter: -  ")


def held_display(bridge, unit, msg):
    if unit or msg[0] != 0x90 or msg[1] not in HELD_LETTER:
        return
    if msg[2]:
        for number in HELD_LETTER:   # like Logic: the view's button lights up
            note(bridge, 0, number, number == msg[1])
        HELD["view"] = bridge.surface.snapshot()["assign"]
        assign_display(bridge, HELD_LETTER[msg[1]] + "_")
    elif "view" in HELD:
        view = HELD.pop("view")
        if msg[1] == 0x29 and SEND_VIEW["on"]:       # the Send menu may have changed it
            view = "DL" if SEND_VIEW.get("one") else "S%d" % SEND_VIEW["slot"]
        bridge.loop.call_later(0.05, assign_display, bridge, view)


class DemoMenu(object):
    """Stands in for LogicMenu: Low Latency Monitoring Mode, the tempo and markers."""

    def __init__(self, multiple_tempos=False):
        self.on = False
        self.bpm = 120.0
        self.multiple_tempos = multiple_tempos

    def low_latency(self):
        return self.on

    def toggle_low_latency(self):
        self.on = not self.on
        return True

    def create_marker(self):
        self.markers = getattr(self, "markers", 0) + 1
        print("Demo: marker %d created" % self.markers)
        return True

    def close_write_alert(self):
        print("Demo: Logic's alert about Write mode closed")
        return True

    def screen_off(self):
        return False

    def tempo(self):
        return self.bpm

    def set_tempo(self, bpm):
        if self.multiple_tempos:
            raise MultipleTempos(self.bpm)
        self.bpm = bpm
        return bpm


SIM = []   # the ChannelEq simulation, once the bridge exists

# Channel EQ as Logic lays it out on 8 Mackie units in EQ mode, on a stereo track (as seen
# with Logic 11 in December 2026): each band's frequency, gain or slope, Q and on/off, then
# the analyzer and the other settings. (short name, kind, value). An earlier recording had
# all the gains first, then the frequencies: the page finds the settings by name either way.
# "choice" settings take their value from CHOICES; only "AsmStr" and "SidOnl" were seen.
EQ_PARAMS = [
    ("LoCutF", "f", 40.0), ("LoCutS", "s", 12), ("LoCutQ", "q", 0.71), ("LCO/Of", "on", True),
    ("LoShF", "f", 75.0), ("LoShGa", "g", 0.0), ("LoShQ", "q", 1.0), ("LSO/Of", "on", False),
    ("Peak1F", "f", 100.0), ("Pea1Ga", "g", 2.5), ("Peak1Q", "q", 0.6), ("Pe1On/", "on", True),
    ("Peak2F", "f", 250.0), ("Pea2Ga", "g", -3.0), ("Peak2Q", "q", 1.2), ("Pe2On/", "on", True),
    ("Peak3F", "f", 1040.0), ("Pea3Ga", "g", 0.0), ("Peak3Q", "q", 0.41), ("Pe3On/", "on", True),
    ("Peak4F", "f", 2500.0), ("Pea4Ga", "g", 4.0), ("Peak4Q", "q", 0.8), ("Pe4On/", "on", True),
    ("HiShF", "f", 7500.0), ("HiShGa", "g", 2.0), ("HiShQ", "q", 1.0), ("HSO/Of", "on", True),
    ("HiCutF", "f", 20000.0), ("HiCutS", "s", 24), ("HiCutQ", "q", 0.71), ("HCO/Of", "on", False),
    ("AnOn/O", "x", "On"), ("AnlRes", "x", "Medium"), ("AnlTop", "x", "0 dB"), ("MasGai", "mg", 0.0),
    ("", "x", ""), ("AnlPos", "x", "Post Q"), ("AnlrMd", "x", "Peak"), ("", "x", ""),
    ("Ga-QCo", "on", True), ("G-QCou", "choice", "AsmStr"), ("", "x", ""), ("AnlzrD", "x", "10dB/s"),
    ("CPrcss", "choice", "Stereo"), ("ViMaGa", "x", "On"), ("EQDBSM", "x", "Warped"), ("Ovrsmp", "on", True),
    ("AnlRan", "x", "60 dB"), ("", "x", ""), ("EQScSh", "x", "0"),
]
CHOICES = {"CPrcss": ["Stereo", "LftOnl", "RgtOnl", "MidOnl", "SidOnl"],
           "G-QCou": ["Light", "Medium", "Strong", "AsmLgt", "AsmMed", "AsmStr"]}
EXTRA_LONG = {"MasGai": "Master Gain", "CPrcss": "Processing", "Ga-QCo": "Gain-Q Couple",
              "G-QCou": "Couple Strength", "Ovrsmp": "Oversampling"}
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
    if kind in ("g", "mg"):
        text = "%+.1f dB" % v if abs(v) >= 0.05 else "0.0 dB"
        return text if len(text) <= 7 else text.replace(" ", "")[:7]
    if kind == "q":
        return "%.2f" % v
    if kind == "s":
        return str(v)
    if kind == "on":
        return "On" if v else "Off"
    return v


# Plug-ins: Lead Vx's eight inserts (see TRACK_INSERTS for the other tracks').
INSERTS = ["Cha EQ", "Comprs", "", "NoiGat", "DeEss2", "Gain", "", "AdLimt"]
INSERTS_ON = [True, True, False, True, True, True, False, True]   # Logic shows "*" before one that is off
# Each track's inserts and which are on. Logic's own list of the selected track's ("PL") shows
# Lead Vx's (INSERTS) whichever track is selected: as recorded with Logic 11, it doesn't follow
# the selected track. Its view of every track's, a slot at a time ("P1".."P8"), does.
TRACK_INSERTS = {0: (["Cha EQ", "", "Comprs"], [True, False, False]),
                 1: (["Comprs", "Gain"], [True, False]),
                 3: (["Cha EQ", "Comprs", "", "", "AdLimt"], [True, True, False, False, False]),
                 6: (INSERTS, INSERTS_ON)}
for _names, _on in TRACK_INSERTS.values():
    _names.extend([""] * (8 - len(_names)))
    _on.extend([False] * (8 - len(_on)))


def track_inserts(g):
    """A track's 8 insert slots and which are on (none on a track without any)."""
    return TRACK_INSERTS.setdefault(g, ([""] * 8, [False] * 8))
# A plug-in's settings: [short name, value, format, step, lowest, highest, long name, wide format].
# A number step is added per V-Pot step; "x1.06" multiplies (as Logic turns frequencies,
# ratios and times). A format that is a tuple names the choices, the value is the index.
# The Compressor as seen with Logic 11 on a Mackie unit and 7 extenders: 20 settings, 4 a
# unit, each with a long name and a value without units over two knobs ("wide"). With one
# unit, or on every unit when opened with Name/Value on (Logic's quirk), it shows the first
# 8 with short names and units ("Thrs" "-14.0", "Attack" "5.5 ms", "MakeUp" "8.5 dB").
# Seen: Circuit Type to State, and their first 8 short names; the rest are guesses.
COMPRESSOR = [
    ["CirTyp", 5, ("Platin", "StdVCA", "StdFET", "ClsVCA", "VntVCA", "VintgT", "VntOpt"), 1, 0, 6,
     "Circuit Type", ("Platinum Digital", "Studio VCA", "Studio FET", "Classic VCA", "Vintage VCA",
                      "Vintage FET", "Vintage Opto")],
    ["Thrs", -14.0, "%.1f", 0.5, -60, 0, "Threshold", "%.1f"],
    ["Ratio", 2.2, "%.1f:1", "x1.06", 1, 30, "Ratio", "%.1f:1"],
    ["Attack", 5.5, "%.1f ms", "x1.08", 0.1, 200, "Attack", "%.1f"],
    ["Rel", 150.0, "%.1f", "x1.08", 5, 5000, "Release", "%.1f"],
    ["AutRel", 0, ("Off", "On"), 1, 0, 1, "Auto Release", ("Off", "On")],
    ["MakeUp", 8.5, "%.1f dB", 0.5, -30, 30, "Make Up", "%.1f"],
    ["AutGai", 0, ("Off", "0 dB", "-12 dB"), 1, 0, 2, "Auto Gain", ("Off", "0 dB", "-12 dB")],
    ["Knee", 0.5, "%.1f", 0.1, 0, 1, "Knee", "%.1f"],
    ["PkRMS", 0, ("Peak", "RMS"), 1, 0, 1, "Peak/RMS", ("Peak", "RMS")],
    ["LimOn", 1, ("Off", "On"), 1, 0, 1, "Limiter On", ("Off", "On")],
    ["LimThr", -0.4, "%.1f", 0.1, -30, 0, "Limiter Thrs", "%.1f"],
    ["Distor", 1, ("Off", "Soft", "Hard", "Clip"), 1, 0, 3, "Distortion", ("Off", "Soft", "Hard", "Clip")],
    ["Mix", 100.0, "%.0f%%", 1, 0, 100, "Mix", "%.1f"],
    ["OutGai", 0.0, "%.1f dB", 0.5, -30, 30, "Output Gain", "%.1f"],
    ["SCDet", 0, ("Max", "Sum", "Left", "Right"), 1, 0, 3, "SidChinDetcto", ("Max", "Sum", "Left", "Right")],
    ["State", 0, ("Off", "On"), 1, 0, 1, "State", ("Off", "On")],
    ["Mode", 0, ("LP", "BP", "HP", "ParEQ", "HShelf"), 1, 0, 4, "Mode", ("LP", "BP", "HP", "ParEQ", "HShelf")],
    ["Freq", 7040.0, "%.0f", "x1.06", 20, 20000, "Frequency", "%.1f"],
    ["Q", 1.0, "%.2f", 0.05, 0.1, 100, "Q", "%.2f"],
    ["Gain", 0.0, "%.1f dB", 0.5, -20, 20, "Gain", "%.1f"],
]
COMP_PARAMS = [list(p) for p in COMPRESSOR]   # the open plug-in's settings

# Gain as recorded from Logic 11 with extenders (long names, wide values): Gain "0.0",
# Balance "0.0", Phase Left/Right "Norm", Swap L/R "Norm", Make Mono "Stereo". Guessed:
# the short names and units (one unit), the ranges and steps, and the values when on.
GAIN = [
    ["Gain", 0.0, "%.1f dB", 0.5, -50, 50, "Gain", "%.1f"],
    ["Balnce", 0.0, "%.1f", 1, -100, 100, "Balance", "%.1f"],
    ["PhaseL", 0, ("Norm", "Invert"), 1, 0, 1, "Phase Left", ("Norm", "Invert")],
    ["PhaseR", 0, ("Norm", "Invert"), 1, 0, 1, "Phase Right", ("Norm", "Invert")],
    ["SwapLR", 0, ("Norm", "Swap"), 1, 0, 1, "Swap L/R", ("Norm", "Swap")],
    ["MkMono", 0, ("Stereo", "Mono"), 1, 0, 1, "Make Mono", ("Stereo", "Mono")],
]
GAIN_PARAMS = [list(p) for p in GAIN]
# Gain on a mono track (--gain-mono): only Gain and one Phase Invert, as in Logic's window.
# Not recorded: the names and values are guesses.
GAIN_MONO = [
    ["Gain", 0.0, "%.1f dB", 0.5, -50, 50, "Gain", "%.1f"],
    ["Phase", 0, ("Norm", "Invert"), 1, 0, 1, "Phase Invert", ("Norm", "Invert")],
]

# The Adaptive Limiter, as recorded from Logic 11 with extenders (wide layout): Input Scale,
# Gain, Out Ceiling, a blank setting, then Lookahead and Remove DC. Values without units.
# The short names (one unit), ranges and steps are guesses.
LIMITER = [
    ["InScal", 0.0, "%.1f dB", 0.5, -30, 12, "Input Scale", "%.1f"],
    ["Gain", 3.0, "%.1f dB", 0.5, 0, 30, "Gain", "%.1f"],
    ["OutCei", 0.0, "%.1f dB", 0.1, -20, 0, "Out Ceiling", "%.1f"],
    ["", 0, "", 0, 0, 0, "", ""],   # Logic shows nothing here
    ["LookAh", 50, "%.0f ms", 1, 0, 100, "Lookahead", "%.0f"],
    ["RemDC", 1, ("Off", "On"), 1, 0, 1, "Remove DC", ("Off", "On")],
]
LIMIT_PARAMS = [list(p) for p in LIMITER]

# The Noise Gate as read from Logic 11 with extenders (wide layout, defaults): long names,
# values and their spelling ("Characterstcs") as seen. Guessed: the short names and narrow
# formats, the ranges and steps, Mode's "Ducking" and Characterstcs' "Notch".
NOISE_GATE = [
    ["Mode", 0, ("Gate", "Duck"), 1, 0, 1, "Mode", ("Gate", "Ducking")],
    ["Thrs", -50.0, "%.0f dB", 1, -100, 0, "Threshold", "%.0f"],
    ["Reduct", -100.0, "%.0f dB", 1, -100, 20, "Reduction", "%.0f"],
    ["Hyst", -3.0, "%.1f dB", 0.5, -20, 0, "Hysteresis", "%.1f"],
    ["Attack", 3.0, "%.0f ms", "x1.1", 1, 200, "Attack", "%.0f"],
    ["Hold", 40.0, "%.0f ms", "x1.08", 1, 2000, "Hold", "%.0f"],
    ["Rel", 10.0, "%.1f", "x1.08", 2, 10000, "Release", "%.1f"],
    ["LookAh", 0.0, "%.1f ms", 0.5, 0, 10, "Lookahead", "%.1f"],
    ["FltOn", 0, ("Off", "On"), 1, 0, 1, "Filter On", ("Off", "On")],
    ["Charac", 0, ("BndPas", "Notch"), 1, 0, 1, "Characterstcs", ("Bandpass", "Notch")],
    ["LoCut", 20.0, "%.0f", "x1.06", 20, 20000, "Low Cutoff", "%.0f"],
    ["HiCut", 20000.0, "%.0f", "x1.06", 20, 20000, "High Cutoff", "%.0f"],
    ["Monitr", 0, ("Off", "On"), 1, 0, 1, "Monitor", ("Off", "On")],
]
GATE_PARAMS = [list(p) for p in NOISE_GATE]

# DeEsser 2 as recorded from Logic 11 (wide layout, default settings): Detector Freq, Threshold,
# a blank cell, Max Reduction | a blank cell, Filter Solo. Logic hides two settings: blank names
# and values. The ranges, steps and short names (one unit) are guesses.
HIDDEN = ["", 0, "", 0, 0, 0, "", ""]
DEESSER = [
    ["DetFrq", 7001.0, "%.0f", "x1.03", 500, 20000, "Detector Freq", "%.0f"],
    ["Thrs", -9.5, "%.1f", 0.5, -60, 0, "Threshold", "%.1f"],
    list(HIDDEN),
    ["MaxRed", 20.0, "%.1f", 0.5, 0, 40, "Max Reduction", "%.1f"],
    list(HIDDEN),
    ["FltSol", 0, ("Off", "On"), 1, 0, 1, "Filter Solo", ("Off", "On")],
]
DEESS_PARAMS = [list(p) for p in DEESSER]
WIDE_PLUGINS = ("Compressor", "Noise Gate", "DeEsser 2", "Adaptive Limiter",
                "Gain")   # shown 4 settings a unit, with long names


# --reverb adds a plug-in that is slow to open and has "--" as the value of some settings.
REVERB_PARAMS = [["Dry", 0.0, "%.1f dB", 0.5, -60, 0], ["Wet", -6.0, "%.1f dB", 0.5, -60, 0],
                 ["PreDly", 0.0, "%.0f ms", 1, 0, 500], ["Length", 100.0, "%.0f%%", 1, 10, 200],
                 ["Size", 1.0, "%.1f", 0.1, 0.1, 2], ["LoShel", 0.0, "--", 0], ["HiShel", 0.0, "--", 0],
                 ["FltOff", 0.0, "--", 0], ["Density", 50.0, "%.0f%%", 1, 0, 100],
                 ["Rev", 0, ("Off", "On"), 1, 0, 1], ["Width", 0.0, "%.0f", 1, -100, 100]]
COMP_ONLY = list(COMP_PARAMS)
OPENS = {"Comprs": (COMP_ONLY, "Compressor"), "NoiGat": (GATE_PARAMS, "Noise Gate"),
         "DeEss2": (DEESS_PARAMS, "DeEsser 2"), "AdLimt": (LIMIT_PARAMS, "Adaptive Limiter"),
         "Gain": (GAIN_PARAMS, "Gain"),
         "SpacD": (REVERB_PARAMS, "Space Designer")}
STARTS = [("comp", "Comprs"), ("gate", "NoiGat"), ("deess", "DeEss2"), ("limit", "AdLimt"),
          ("gain", "Gain")]   # --comp...: open in that plug-in
WIDE = 4   # settings a unit in the wide layout
SLOW = {"delay": 0.1}


class ChannelEq(object):
    """Just enough of Logic's EQ mode to try the page's EQ graph, quirks included:

    - after a turn the cell shows the live value with the long name for a second,
      then the value from the last full redraw (until Name/Value is pressed);
    - entering EQ with Name/Value on shows the first unit's text on every unit.
    """

    def __init__(self, bridge):
        self.bridge = bridge
        self.mode = "pan"
        self.across = 1          # the slot shown for every track ("P1".."P8")
        self.name_value = False
        self.loading = False     # a plug-in is opening: the display stays as it was
        self.real_mutes = None   # the MUTE lights to put back (see flash_mutes)
        self.garbled = False
        self.shifted = False     # Logic's shifted values (see from_page)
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
                self.garbled = False
            elif note == 0x2A:    # Pan
                self.mode = "pan"
            elif note in (0x28, 0x29, 0x2D):   # other views: the rest of the demo draws them
                self.mode = "other"
                return
            elif self.mode == "pl" and unit == 0 and 0x20 <= note <= 0x27 and getattr(self, "shift", False):
                if INSERTS[note - 0x20]:        # Shift + knob: switch that plug-in on or off
                    INSERTS_ON[note - 0x20] = not INSERTS_ON[note - 0x20]
                    self.message("Insert %d Bypass (%s (s))" % (note - 0x1F, INSERTS[note - 0x20]))
                    self.flash_mutes()
                    return
            elif self.mode == "pl" and unit == 0 and 0x20 <= note <= 0x27:
                if self.open_slot(INSERTS[note - 0x20], note - 0x1F):   # a knob: open that slot's
                    return
            elif self.mode == "p1" and note in (0x60, 0x61):
                # Up and Down: the slot before or after, for every track (as recorded with
                # Logic 11: the first and the last don't move, and Logic sends nothing)
                slot = max(1, min(8, self.across + (1 if note == 0x61 else -1)))
                if slot == self.across:
                    return
                self.across = slot
            elif self.mode == "p1" and 0x20 <= note <= 0x27 and unit * 8 + note - 0x20 < len(TRACKS):
                names, on = track_inserts(unit * 8 + note - 0x20)
                i = self.across - 1
                if getattr(self, "shift", False):
                    if names[i]:                  # Shift + knob: switch it on or off
                        on[i] = not on[i]
                        self.message("Insert %d Bypass (%s (s))" % (self.across, names[i]))
                    return
                if self.open_slot(names[i], self.across):   # a knob: open that track's plug-in
                    return
            elif self.mode == "comp" and 0x20 <= note <= 0x27:
                i = self.comp_index(unit, note - 0x20)   # a setting's knob pressed
                if i < len(COMP_PARAMS) and isinstance(COMP_PARAMS[i][2], tuple):
                    p = COMP_PARAMS[i]                   # a choice: the next one
                    p[1] = (p[1] + 1) % len(p[2])
                elif i < len(COMP_PARAMS):               # here, 0 or back to 1
                    COMP_PARAMS[i][1] = 0.0 if COMP_PARAMS[i][1] else 1.0
            elif note == 0x34:    # Name/Value
                self.name_value = not self.name_value
                self.garbled = self.shifted = False
            else:
                return
            self.drawn = list(self.values)
            self.comp_drawn = [p[1] for p in COMP_PARAMS]
            self.draw()
        elif msg[0] == 0xB0 and 0x10 <= msg[1] <= 0x17 and self.mode in ("eq", "comp"):
            steps = msg[2] & 0x0F
            d = -steps if msg[2] & 0x40 else steps
            i = unit * 8 + msg[1] - 0x10
            if self.mode == "eq":
                self.turn(i, d)
                return
            i = self.comp_index(unit, msg[1] - 0x10)
            if i < len(COMP_PARAMS):
                COMP_PARAMS[i][1] = comp_turn(COMP_PARAMS[i], d)
                self.touched = (i, self.bridge.loop.time() + 1.0)
                self.draw()

    def comp_wide(self):
        """A plug-in of WIDE_PLUGINS with extenders: 4 settings a unit, long names (see COMPRESSOR)."""
        return SLOW.get("name", "Compressor") in WIDE_PLUGINS and EXTENDERS > 0 and not self.garbled

    def comp_index(self, unit, ch):
        """The setting under a knob of the open plug-in."""
        return unit * WIDE + ch // 2 if self.comp_wide() else unit * 8 + ch

    def open_slot(self, plugin, slot):
        """A knob pressed over a plug-in: open it. True if the display is drawn later."""
        if plugin in OPENS:
            COMP_PARAMS[:], SLOW["name"] = OPENS[plugin]
            self.mode = "comp"
            self.slot = slot
            self.garbled = self.name_value
            self.comp_drawn = [p[1] for p in COMP_PARAMS]
            self.message("Insert %d Instantiate" % self.slot)
            self.loading = True
            self.bridge.loop.call_later(SLOW["delay"] if plugin == "SpacD" else 0.1, self.loaded)
            return True
        if plugin == "Cha EQ":
            self.mode = "eq"
            # As recorded: opened from the list with Name/Value on, every unit's values
            # are the first unit's moved along a cell more (until Name/Value is pressed).
            self.shifted = self.name_value
            return False
        return True

    def flash_mutes(self):
        """As recorded: the MUTE lights show the bypassed inserts ("PM"), then all
        of them light for a moment, then the real ones come back."""
        units = range(1 + EXTENDERS)
        if self.real_mutes is None:
            self.real_mutes = [[self.bridge.units[u].surface.leds.get("mute%d" % ch, 0) for ch in range(8)]
                               for u in units]

        def lights(of):
            for u in units:
                for ch in range(8):
                    note(self.bridge, u, 0x10 + ch, of(u, ch))

        def back():
            if self.real_mutes and self.bridge.loop.time() > self.mutes_back:
                real, self.real_mutes = self.real_mutes, None
                lights(lambda u, ch: real[u][ch])
                self.draw()

        self.draw()
        assign_display(self.bridge, "PM")
        lights(lambda u, ch: bool(INSERTS[ch]) and not INSERTS_ON[ch])
        self.bridge.loop.call_later(0.1, lambda: (assign_display(self.bridge, "PL"), lights(lambda u, ch: True)))
        self.mutes_back = self.bridge.loop.time() + 0.35
        self.bridge.loop.call_later(0.4, back)

    def loaded(self):
        self.loading = False
        self.draw()

    def message(self, text):
        """Logic's message over the start of the first display, for a moment."""
        lcd(self.bridge, 0, 0, text.ljust((len(text) // 7 + 1) * 7))
        self.bridge.loop.call_later(0.6, self.draw)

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
        elif kind == "mg":
            v = min(24.0, max(-24.0, round((v + 0.5 * d) * 10) / 10))
        elif kind == "choice":
            options = CHOICES[name]
            v = options[min(len(options) - 1, max(0, options.index(v) + (1 if d > 0 else -1)))]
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
        if self.loading:
            return
        if self.mode == "pan":
            setup(self.bridge)
            return
        if self.mode == "other":
            return
        if self.mode in ("p1", "pl", "comp"):
            self.draw_plugins()
            return
        stream = [eq_text(p[1], v) for p, v in zip(EQ_PARAMS, self.drawn)] + [""] * 64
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
            if self.shifted and self.mode == "eq":
                values = stream[unit:unit + 8]
            if self.mode == "eq1":
                g = unit * 8
                line1 = "".join(n[:6].ljust(7) for n in TRACKS[g:g + 8]).ljust(56)
                line2 = "".join(("LoCutF" if g + ch < len(TRACKS) else "-").ljust(7) for ch in range(8))
            elif self.name_value:
                line1 = "".join(n.ljust(7) for n in names)
                line2 = "".join(v[:7].ljust(7) for v in values)
                if self.touched and self.touched[0] // 8 == unit:
                    ch = self.touched[0] % 8
                    long = EXTRA_LONG.get(names[ch]) or "%s %s" % (names[ch][:-2], LONG_NAMES[EQ_PARAMS[self.touched[0]][1]])
                    long = long[:14]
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
    """Logic's Plug-in view: every track's insert in one slot ("P1".."P8"), the
    selected track's inserts ("PL", repeated on every unit, as Logic does), or the
    open plug-in's settings over the knobs."""
    header = 'Track 7 "Lead Vx"              Inserts         Page 1/1 '
    for unit in range(1 + EXTENDERS):
        if self.mode == "p1":
            g = unit * 8
            names = TRACKS[g:g + 8]
            line1 = "".join(n[:6].ljust(7) for n in names)
            cells = []
            for ch in range(8):
                if g + ch >= len(TRACKS):
                    cells.append("-")
                    continue
                if self.name_value:
                    cells.append("Ins%dPl" % self.across)   # like Logic: the slot's label
                    continue
                names, on = track_inserts(g + ch)
                name = names[self.across - 1]
                cells.append((("" if on[self.across - 1] else "*") + name)[:6] if name else "--")
            line2 = "".join(c.ljust(7) for c in cells)
        elif self.mode == "pl":
            names = ["Ins%dPl" % (ch + 1) for ch in range(8)]
            values = [(("" if on else "*") + v) if v else "--" for v, on in zip(INSERTS, INSERTS_ON)]
            line1 = "".join(n.ljust(7) for n in names) if self.name_value else header
            line2 = "".join(v[:7].ljust(7) for v in (values if self.name_value else names))
        else:
            # As recorded from Logic: the slot's number instead of "PL"; opened with Name/Value on,
            # the first unit's values on every unit; after a turn the value from before
            # comes back with the short name, until the next full redraw.
            live = self.touched[0] if self.touched else None
            if self.name_value and self.comp_wide():
                params = COMP_PARAMS[unit * WIDE:unit * WIDE + WIDE]
                line1 = "".join(p[6][:14].ljust(14) for p in params).ljust(56)
                line2 = "".join(comp_text(p, p[1] if live == unit * WIDE + j else
                                          self.comp_drawn[unit * WIDE + j], True)[:14].ljust(14)
                                for j, p in enumerate(params))
                line1 = (line1[:len(params) * 14] + "-".ljust(14) * (WIDE - len(params)))
                lcd(self.bridge, unit, 0, line1.ljust(56)[:56])
                lcd(self.bridge, unit, 56, line2.ljust(56)[:56])
                continue
            first = unit * 8
            params = COMP_PARAMS[first:first + 8]
            names = [p[0] for p in params] + ["-"] * (8 - len(params))
            shown = COMP_PARAMS[:8] if self.garbled else params
            base = 0 if self.garbled else first
            values = [comp_text(p, p[1] if live == base + j else self.comp_drawn[base + j])
                      for j, p in enumerate(shown)] + ["-"] * (8 - len(shown))
            if self.name_value:
                line1 = "".join(n.ljust(7) for n in names)
                line2 = "".join(v[:7].ljust(7) for v in values)
                if live is not None and live // 8 == unit:
                    ch = live % 8
                    name = params[ch][6] if len(params[ch]) > 6 else "Circuit %s" % names[ch]
                    long = name.ljust(21)[:56 - ch * 7] if ch < 7 else names[ch]
                    line1 = (line1[:ch * 7] + long + line1[ch * 7 + len(long):])[:56]
                    line2 = (line2[:ch * 7 + 7] + " " * 14 + line2[ch * 7 + 21:])[:56]
            else:
                line1 = 'Track 12 "Lead Vocal 1" Ins.%d "%s (s/s)" Page 1/ ' % (self.slot, SLOW["name"])
                line2 = "".join(n.ljust(7) for n in names)
            for ch in range(8):   # each knob's ring, as Logic shows it
                self.bridge.handle_midi([0xB0, 0x30 + ch, comp_ring(params[ch]) if ch < len(params) else 0], unit)
        lcd(self.bridge, unit, 0, line1.ljust(56)[:56])
        lcd(self.bridge, unit, 56, line2.ljust(56)[:56])
    text = "P%d" % self.across if self.mode == "p1" else "PL" if self.mode == "pl" else "P%d" % self.slot
    for i, code in enumerate([ord(text[0]), ord(text[1])]):
        self.bridge.handle_midi([0xB0, 0x4B - i, code], 0)


ChannelEq.draw_plugins = _draw_plugins


def comp_text(p, v, wide=False):
    """A plug-in setting's value as Logic shows it (see COMPRESSOR)."""
    fmt = p[7] if wide and len(p) > 7 else p[2]
    if isinstance(fmt, tuple):
        return fmt[int(v)]
    return fmt % v if "%" in fmt else fmt


def comp_ring(p):
    """A plug-in setting's V-Pot ring, as Logic shows it: 0 without ends; from the middle
    for one that goes both ways, else filled from the left."""
    if len(p) < 6 or isinstance(p[2], tuple) or p[5] <= p[4]:
        return 0
    lo, hi, v = p[4], p[5], p[1]
    if isinstance(p[3], str) and lo > 0:
        f = math.log(max(v, lo) / lo) / math.log(hi / lo)
    else:
        f = (v - lo) / (hi - lo)
    pos = 1 + int(round(min(1.0, max(0.0, f)) * 10))
    return (0x10 if lo < 0 < hi else 0x20) | pos


def comp_turn(p, d):
    """A plug-in setting after d V-Pot steps, kept between its ends."""
    v, step = p[1], p[3]
    if isinstance(p[2], tuple):
        return min(len(p[2]) - 1, max(0, int(v) + (1 if d > 0 else -1)))
    if isinstance(step, str):
        v = v * float(step[1:]) ** d
    else:
        v = v + d * step
    if len(p) > 5:
        v = min(p[5], max(p[4], v))
    return round(v, 2)

BRIDGE = []        # the running bridge, once it exists
LAG = [0.0]        # seconds before Logic sees what the page sends (--lag)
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
         6: {1: ["Bus 1", -8.0], 2: ["Bus 2", -20.0], 3: ["Bus 5", -3.1], 4: ["Bus 12", -30.0]},
         7: {1: ["Bus 1", -15.0]}}
# Fader position of a send's level (points measured in Logic)
LEVELS = [(0, -90.0), (500, -60.0), (2000, -45.0), (4000, -30.0), (5167, -21.1), (6400, -15.3), (7600, -10.1),
          (8962, -7.6), (11208, -3.1), (12443, 0.0), (13650, 3.0), (14900, 6.0), (16383, 6.0)]
SELECTED = [6]


def scale(x, points):
    for (a, b), (c, d) in zip(points, points[1:]):
        if x <= c:
            return b + (x - a) * (d - b) / float(c - a)
    return points[-1][1]


def all_sends(bridge):
    """Logic's "All Sends" layout, as recorded: every unit shows the selected track's
    buses on the displays and its levels on the faders."""
    sends = SENDS.get(SELECTED[0], {})
    for unit in range(1 + EXTENDERS):
        lcd(bridge, unit, 0, "".join(("Sen%dIn" % n).ljust(7) for n in range(1, 9)))
        lcd(bridge, unit, 56, "".join((sends[n][0] if n in sends else "--").ljust(7) for n in range(1, 9)))
        for n in range(1, 9):
            v = int(scale(sends[n][1], [(b, a) for a, b in LEVELS])) if n in sends else 0
            bridge.handle_midi([0xE0 | (n - 1), v & 0x7F, v >> 7], unit)


def all_sends_message(bridge):
    if SEND_VIEW.get("one"):
        lcd(bridge, 0, 7, "All Sends: Destination on VPots, Level on Faders ")
        bridge.loop.call_later(2, lambda: SEND_VIEW.get("one") and all_sends(bridge))


def all_sends_knob(bridge, ch, steps):
    """A knob turned there proposes another bus, which blinks until it's pressed."""
    send = SENDS.get(SELECTED[0], {}).get(ch + 1)
    dest = PROPOSED.get(ch, send[0] if send else "--")
    at = BUSES.index(dest)
    PROPOSED[ch] = BUSES[max(0, min(len(BUSES) - 1, at + steps))]
    # As recorded: it passes through some on the way.
    for delay, n in ((0.03, at + steps // 2), (0.09, at + steps)):
        bridge.loop.call_later(delay, all_sends_proposal, bridge, ch, BUSES[max(0, min(len(BUSES) - 1, n))])
    BLINK[0] += 1
    bridge.loop.call_later(1.2, blink, bridge, ch, BLINK[0], False)


def all_sends_proposal(bridge, ch, dest, what="Destination"):
    if SEND_VIEW.get("one"):
        at = min(ch, 5) * 7
        all_sends(bridge)
        lcd(bridge, 0, at, ("Send %d %s" % (ch + 1, what)).ljust(21))
        lcd(bridge, 0, 56 + at, dest.ljust(21))


BLINK = [0]


def blink(bridge, ch, turn, on):
    if turn == BLINK[0] and ch in PROPOSED and SEND_VIEW.get("one"):
        all_sends(bridge)
        lcd(bridge, 0, 56 + ch * 7, (PROPOSED[ch].replace("Output", "Out") if on else "").ljust(7))
        bridge.loop.call_later(0.35, blink, bridge, ch, turn, not on)


def all_sends_press(bridge, ch):
    dest = PROPOSED.pop(ch, None)
    if dest is None:
        return
    sends = SENDS.setdefault(SELECTED[0], {})
    if dest == "--":
        sends.pop(ch + 1, None)
    else:
        sends.setdefault(ch + 1, [dest, -90.0])[0] = dest
    all_sends_proposal(bridge, ch, dest, "Instantiate")
    bridge.loop.call_later(0.6, lambda: SEND_VIEW.get("one") and all_sends(bridge))


def leave_all_sends(bridge):
    if SEND_VIEW.pop("one", None):
        PROPOSED.clear()
        assign_display(bridge, "S_")
        for g in range(8 * (1 + EXTENDERS)):     # the faders are volumes again
            v = FADERS[g] if g < len(TRACKS) else 0
            bridge.handle_midi([0xE0 | g % 8, v & 0x7F, v >> 7], g // 8)
PAN_VALUE = "0".ljust(7)   # Logic's Pan view shows each pan's value ("Pan" is Name/Value mode)
BUSES = ["--"] + ["Output %d" % n for n in range(1, 21)] + ["Bus %d" % n for n in range(1, 257)]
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
    if SEND_VIEW.get("one"):
        return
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
        leave_all_sends(bridge)
        view["on"] = True
    elif 0x28 <= number <= 0x2D:
        leave_all_sends(bridge)
        if view["on"]:
            view["on"] = False
            for unit in range(1 + EXTENDERS):
                unit_display(bridge, unit)
        assign_display(bridge, {0x28: "TR", 0x2A: "PN", 0x2B: "PL", 0x2C: "EQ", 0x2D: "IN"}[number])
        return
    elif view["on"] and view["held"] and number == 0x27:
        view["one"] = True
        assign_display(bridge, "DL")
        all_sends(bridge)
        bridge.loop.call_later(0.05, all_sends_message, bridge)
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
    if SEND_VIEW.get("one"):
        return
    names = TRACKS[unit * 8:unit * 8 + 8]
    lcd(bridge, unit, 0, "".join(n[:6].ljust(7) for n in names).ljust(56))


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
    cells = [n[:6].ljust(7) for n in names] + [" " * 7] * (8 - len(names))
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
            if msg[2] or not SEND_VIEW.get("one"):
                send_menu(bridge, bool(msg[2]))
    if unit == 0 and msg[0] == 0x90 and msg[2]:
        send_view_key(bridge, msg[1])
    if (SEND_VIEW["on"] and not SEND_VIEW["held"] and msg[0] == 0x90 and msg[2]
            and 0x20 <= msg[1] <= 0x27):
        if SEND_VIEW.get("one"):
            all_sends_press(bridge, msg[1] - 0x20)
            return
        confirm_dest(bridge, unit * 8 + msg[1] - 0x20)
    if SEND_VIEW["on"] and msg[0] == 0xB0 and 0x10 <= msg[1] <= 0x17:
        steps = -(msg[2] & 0x0F) if msg[2] & 0x40 else msg[2] & 0x0F
        if SEND_VIEW.get("one"):
            all_sends_knob(bridge, msg[1] - 0x10, steps)
            return
        send_knob(bridge, unit, msg[1] - 0x10, steps)
    if SIM and SIM[0].mode == "pan" and not SEND_VIEW["on"]:
        pan_from_page(bridge, unit, msg)
    if msg[0] == 0x90 and msg[2] and 0x18 <= msg[1] <= 0x1F and unit * 8 + msg[1] - 0x18 < len(TRACKS):
        note(bridge, SELECTED[0] // 8, 0x18 + SELECTED[0] % 8, False)
        SELECTED[0] = unit * 8 + msg[1] - 0x18
        note(bridge, unit, msg[1])
        if SEND_VIEW.get("one"):
            PROPOSED.clear()
            all_sends(bridge)
    if SEND_VIEW.get("one") and msg[0] & 0xF0 == 0xE0 and msg[0] & 0x0F < 8:
        send = SENDS.get(SELECTED[0], {}).get((msg[0] & 0x0F) + 1)
        if send and not unit:
            send[1] = scale(msg[1] | msg[2] << 7, LEVELS)
            all_sends(bridge)
            lcd(bridge, 0, (msg[0] & 0x0F) * 7, ("Send %d Level" % ((msg[0] & 0x0F) + 1)).ljust(14)[:56 - (msg[0] & 0x0F) * 7])
            lcd(bridge, 0, 56 + (msg[0] & 0x0F) * 7, ("%+.1f dB" % send[1]).replace(".", ",").ljust(14)[:56 - (msg[0] & 0x0F) * 7])
        return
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
        cells1 = [n[:6].ljust(7) for n in names] + [" " * 7] * (8 - len(names))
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
    lcd(bridge, unit, 0, "".join(n[:6].ljust(7) for n in names).ljust(56))
    lcd(bridge, unit, 56, "".join(PAN_VALUE for _ in names).ljust(56) if names else "   -   " * 8)
    for ch in range(8):
        g = unit * 8 + ch
        pos = PANS[g] if g < len(TRACKS) else 0
        bridge.handle_midi([0xB0, 0x30 + ch, (0x10 | pos | (0x40 if pos == 6 else 0)) if pos else 0], unit)


def pan_from_page(bridge, unit, msg):
    """In the volume view a V-Pot turns the track's pan (the ring, 1-11, 6 the centre), and
    pressing it puts the pan in the centre, as Logic does."""
    if msg[0] == 0xB0 and 0x10 <= msg[1] <= 0x17:
        ch, steps = msg[1] - 0x10, -(msg[2] & 0x0F) if msg[2] & 0x40 else msg[2] & 0x0F
    elif msg[0] == 0x90 and msg[2] and 0x20 <= msg[1] <= 0x27:
        ch, steps = msg[1] - 0x20, None
    else:
        return
    g = unit * 8 + ch
    if g >= len(TRACKS):
        return
    PANS[g] = 6 if steps is None else max(1, min(11, PANS[g] + (1 if steps > 0 else -1)))
    pos = PANS[g]
    bridge.handle_midi([0xB0, 0x30 + ch, 0x10 | pos | (0x40 if pos == 6 else 0)], unit)


def header(unit):
    return [0xF0, 0x00, 0x00, 0x66, 0x14 if unit == 0 else 0x15]


def lcd(bridge, unit, offset, text):
    bridge.handle_midi(header(unit) + [0x12, offset] + [ord(c) for c in text] + [0xF7], unit)


def note(bridge, unit, number, on=True):
    bridge.handle_midi([0x90, number, 0x7F if on else 0x00], unit)


def setup(bridge):
    for unit in range(1 + EXTENDERS):
        names = TRACKS[unit * 8:unit * 8 + 8]
        line1 = "".join(n[:6].ljust(7) for n in names).ljust(56)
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
            if g < len(TRACKS) and not (DARK_CENTRE[0] and PANS[g] == 6):
                pos = PANS[g]
                bridge.handle_midi([0xB0, 0x30 + ch, 0x10 | pos | (0x40 if pos == 6 else 0)], unit)
    bridge.handle_midi([0xE8, MASTER & 0x7F, MASTER >> 7], 0)
    for unit in range(1, 1 + EXTENDERS):
        bridge.handle_midi([0xE8, 0, 0], unit)   # like Logic: extenders get a master at 0
    note(bridge, 0, 0x5E)          # Play
    note(bridge, 0, 0x2A)          # Pan assignment
    note(bridge, 0, 0x50)          # Save: there are changes
    note(bridge, 0, 0x51)          # Undo: there's something to undo
    note(bridge, 0, 0x00 + 6)      # Lead Vx record armed
    note(bridge, SELECTED[0] // 8, 0x18 + SELECTED[0] % 8)      # Lead Vx selected
    light_automation(bridge)       # its automation: Latch
    for g in SOLOED:               # Snare
        note(bridge, g // 8, 0x08 + g % 8)
    for g in MUTED:                # Pad
        note(bridge, g // 8, 0x10 + g % 8)
    for i, code in enumerate([ord("P"), ord("N")]):   # assignment display "PN"
        bridge.handle_midi([0xB0, 0x4B - i, code], 0)


SHOWN = [""] * 10            # the position display's digits as last sent


def digits_at(t):
    t += 1e-6                 # a position on a sixteenth stays on it
    bar = 1 + int(t / 2)
    beat = int(t * 2) % 4 + 1
    sub = int(t * 8) % 4 + 1
    ticks = int(t * 240) % 240 + 1            # Logic's ticks start at 1
    return "%3d%2d%2d%3d" % (bar, beat, sub, ticks)


def changed_digits(t):
    """The digits that differ from what's shown, left to right, as Logic sends them (no dots
    between the groups, only the digits that changed)."""
    out = []
    for i, char in enumerate(digits_at(t)):
        if SHOWN[i] != char:
            SHOWN[i] = char
            out.append([0xB0, 0x49 - i, ord(char)])
    return out


def timecode(bridge, t):
    for msg in changed_digits(t):
        bridge.handle_midi(msg, 0)


async def position_loop(bridge):
    """Like Logic while playing (measured with Logic 11): the position every 25 or 50 ms,
    and now and then its digits split across two moments, so a page can see a position that
    is half old, half new."""
    loop = asyncio.get_event_loop()
    last = loop.time()
    while True:
        if 0x5E in TRANSPORT_ON:      # the playhead moves only while playing
            POSITION[0] += loop.time() - last
        last = loop.time()
        msgs = changed_digits(POSITION[0])
        cut = random.randint(1, len(msgs) - 1) if len(msgs) > 1 and random.random() < 0.3 else 0
        for n, msg in enumerate(msgs):
            if n and n == cut:
                await asyncio.sleep(0.004)
            bridge.handle_midi(msg, 0)
        await asyncio.sleep(0.025 if random.random() < 0.7 else 0.05)


# Bass has volume automation: while playing in Read (or Touch or Latch, untouched) Logic moves
# its fader, sending a position every 0.1 s (the demo's pace: Logic's own varies).
AUTOMATED = {3: (9000, 2500)}         # track: middle and swing of its fader


def automation_play(bridge, t):
    if 0x5E not in TRANSPORT_ON:
        return
    for g, (middle, swing) in AUTOMATED.items():
        unit, ch = divmod(g, 8)
        if AUTOMATION.get(g, "off") == "off" or TOUCHED.get(unit) == ch or g >= len(TRACKS):
            continue
        FADERS[g] = int(middle + swing * math.sin(t * 1.3))
        bridge.handle_midi([0xE0 | ch, FADERS[g] & 0x7F, FADERS[g] >> 7], unit)


CLIP = [False]   # --clip: OH (track 3) reaches 0 dB now and then


def meters(bridge, t):
    for g in range(len(TRACKS)):
        unit, ch = divmod(g, 8)
        if g == 11:   # muted
            continue
        level = int(7 + 4 * abs(math.sin(t * 2.3 + g * 0.9)))
        if CLIP[0] and g == 2:
            level = min(12, int(7 + 5.5 * abs(math.sin(t * 1.1))))   # Mackie's top step: 0 dB
            if level == 12:
                bridge.handle_midi([0xD0, (ch << 4) | 0x0E], unit)  # and over it: overload
        bridge.handle_midi([0xD0, (ch << 4) | level], unit)


async def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--port", type=int, default=8799)
    parser.add_argument("--no-tracks", action="store_true",
                        help="show strips without tracks, as when the page points past the last track")
    parser.add_argument("--full", action="store_true",
                        help="a track on every strip, as in a project with more tracks than strips")
    parser.add_argument("--tracks", type=int, metavar="N",
                        help="a project with N tracks (1 to %d)" % (8 * (1 + EXTENDERS)))
    parser.add_argument("--name-value", action="store_true",
                        help="start with Name/Value on: every track's plug-ins show the slot's label")
    parser.add_argument("--dark-centre", action="store_true",
                        help="don't send centred pans' rings at the start, as Logic may not")
    parser.add_argument("--pairing", action="store_true",
                        help="ask devices for a pairing code (paired devices are forgotten on exit)")
    parser.add_argument("--multiple-tempos", action="store_true",
                        help="a project with tempo changes, whose tempo can't be set")
    parser.add_argument("--lag", type=float, default=0.0, metavar="SECONDS",
                        help="delay what the page sends, like a slow network")
    parser.add_argument("--theme", default="grey", help="the pages' colors: grey or dark")
    parser.add_argument("--eq", action="store_true",
                        help="start in the simulated Channel EQ of the selected track")
    parser.add_argument("--comp", action="store_true",
                        help="start in the simulated Compressor of the selected track")
    parser.add_argument("--gate", action="store_true",
                        help="start in the simulated Noise Gate of the selected track")
    parser.add_argument("--deess", action="store_true",
                        help="start in the simulated DeEsser 2 of the selected track")
    parser.add_argument("--limit", action="store_true",
                        help="start in the simulated Adaptive Limiter of the selected track")
    parser.add_argument("--gain", action="store_true",
                        help="start in the simulated Gain plug-in of the selected track")
    parser.add_argument("--gain-mono", action="store_true",
                        help="the Gain plug-in is on a mono track (with --gain)")
    parser.add_argument("--clip", action="store_true",
                        help="OH (track 3) reaches 0 dB now and then: the red meter tip and peak")
    parser.add_argument("--reverb", type=float, metavar="SECONDS",
                        help="add a plug-in that takes this long to open")
    args = parser.parse_args()
    if args.gain_mono:
        GAIN_PARAMS[:] = [list(p) for p in GAIN_MONO]
    LAG[0] = max(0.0, args.lag)
    CLIP[0] = args.clip
    if args.reverb is not None:
        INSERTS[2], INSERTS_ON[2], SLOW["delay"] = "SpacD", True, args.reverb
    if args.no_tracks:
        del TRACKS[:]
    DARK_CENTRE[0] = args.dark_centre
    if args.full or args.tracks:
        n = 8 * (1 + EXTENDERS)
        if args.tracks:
            n = max(1, min(n, args.tracks))
            del TRACKS[n:], FADERS[n:], PANS[n:]
        TRACKS.extend("Trk %d" % (i + 1) for i in range(len(TRACKS), n))
        FADERS.extend([10000] * (n - len(FADERS)))
        PANS.extend([6] * (n - len(PANS)))
    pairing = None
    if args.pairing:
        store = os.path.join(tempfile.mkdtemp(prefix="legacy-remote-demo-"), "devices.json")
        pairing = Pairing(store, log=print)
    bridge = Bridge(os.path.join(ROOT, "web"), NoMidi, log=lambda *a: None, extenders=EXTENDERS,
                    pairing=pairing, logic_menu=DemoMenu(args.multiple_tempos))
    bridge.set_theme(args.theme)
    await bridge.start("0.0.0.0", args.port)
    setup(bridge)
    BRIDGE.append(bridge)
    SIM.append(ChannelEq(bridge))
    if args.name_value:
        SIM[0].name_value = True
    if args.eq:
        SIM[0].mode = "eq"
        SIM[0].draw()
    for flag, plugin in STARTS:
        if getattr(args, flag):
            COMP_PARAMS[:], SLOW["name"] = OPENS[plugin]
            SIM[0].mode, SIM[0].slot, SIM[0].name_value = "comp", INSERTS.index(plugin) + 1, True
            SIM[0].comp_drawn = [p[1] for p in COMP_PARAMS]
            SIM[0].draw()
            break
    print("Demo running: open http://localhost:%d  (Ctrl+C to stop)" % args.port)
    if pairing:
        print("Pairing code: %s" % format_code(pairing.code))
    loop = asyncio.get_event_loop()
    start = loop.time()
    asyncio.ensure_future(position_loop(bridge))
    while True:
        t = loop.time() - start
        meters(bridge, t)
        automation_play(bridge, t)
        await asyncio.sleep(0.1)


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
