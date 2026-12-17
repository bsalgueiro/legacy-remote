"""Mackie Control Universal (MCU) protocol: keeps the surface state and translates
between Logic's MIDI and the simple events the web page uses.

Pure Python with no I/O, so it can be tested without Logic or CoreMIDI.
"""

import math
import time

MODEL_MAIN = 0x14       # Mackie Control
MODEL_EXTENDER = 0x15   # Mackie Control XT (8 more strips, no transport)
SYSEX_HEADER = [0xF0, 0x00, 0x00, 0x66, MODEL_MAIN]
SERIAL = [ord(c) for c in "LGCYRMT"]          # 7-byte serial number of the main unit
CHALLENGE = [0x01, 0x02, 0x03, 0x04]
FIRMWARE = "V1.02"

STRIPS = 8
MASTER = 8          # fader index of the master fader
FADER_MAX = 16383   # 14-bit pitch bend
LCD_WIDTH = 56      # characters per LCD line (8 strips x 7)

# Per-strip buttons: name -> first note number (strip 0)
STRIP_BUTTONS = {
    "rec": 0x00,
    "solo": 0x08,
    "mute": 0x10,
    "select": 0x18,
    "vpot": 0x20,   # pressing the V-Pot
}

# Global buttons: name -> note number
BUTTONS = {
    # Assignment
    "track": 0x28, "send": 0x29, "pan": 0x2A, "plugin": 0x2B, "eq": 0x2C, "instrument": 0x2D,
    # Fader banks
    "bank_left": 0x2E, "bank_right": 0x2F, "channel_left": 0x30, "channel_right": 0x31,
    "flip": 0x32, "global": 0x33,
    # Display
    "name_value": 0x34, "smpte_beats": 0x35,
    # Function keys
    "f1": 0x36, "f2": 0x37, "f3": 0x38, "f4": 0x39, "f5": 0x3A, "f6": 0x3B, "f7": 0x3C, "f8": 0x3D,
    # Global view
    "midi_tracks": 0x3E, "inputs": 0x3F, "audio_tracks": 0x40, "audio_instruments": 0x41,
    "aux": 0x42, "busses": 0x43, "outputs": 0x44, "user": 0x45,
    # Modifiers
    "shift": 0x46, "option": 0x47, "control": 0x48, "cmd_alt": 0x49,
    # Automation
    "read_off": 0x4A, "write": 0x4B, "trim": 0x4C, "touch": 0x4D, "latch": 0x4E, "group": 0x4F,
    # Utilities
    "save": 0x50, "undo": 0x51, "cancel": 0x52, "enter": 0x53,
    # Transport
    "marker": 0x54, "nudge": 0x55, "cycle": 0x56, "drop": 0x57, "replace": 0x58, "click": 0x59,
    "solo_global": 0x5A, "rewind": 0x5B, "fast_forward": 0x5C, "stop": 0x5D, "play": 0x5E,
    "record": 0x5F,
    # Cursor and jog wheel
    "up": 0x60, "down": 0x61, "left": 0x62, "right": 0x63, "zoom": 0x64, "scrub": 0x65,
    # Misc
    "user_a": 0x66, "user_b": 0x67,
}

# Lights without a button: what the position display shows, SMPTE time or bars and beats
LIGHTS = {"smpte": 0x71, "beats": 0x72}

FADER_TOUCH_NOTE = 0x68    # 0x68-0x6F strips, 0x70 master
VPOT_CC = 0x10             # 0x10-0x17: V-Pot rotation (relative)
VPOT_RING_CC = 0x30        # 0x30-0x37: V-Pot LED ring
JOG_CC = 0x3C
TIMECODE_CC = 0x40         # 0x40 (rightmost) - 0x49 (leftmost)
ASSIGN_CC = 0x4A           # 0x4A (right), 0x4B (left)
TIMECODE_DIGITS = 10

_NOTE_TO_BUTTON = {}
for _name, _note in BUTTONS.items():
    _NOTE_TO_BUTTON[_note] = (_name, None)
for _name, _note in LIGHTS.items():
    _NOTE_TO_BUTTON[_note] = (_name, None)
for _name, _first in STRIP_BUTTONS.items():
    for _ch in range(STRIPS):
        _NOTE_TO_BUTTON[_first + _ch] = (_name, _ch)


def _led_key(name, ch):
    return name if ch is None else "%s%d" % (name, ch)


def _display_char(value):
    """Decode a 7-segment display character (timecode / assignment)."""
    code = value & 0x3F
    char = chr(code + 0x40) if code < 0x20 else chr(code)
    dot = bool(value & 0x40)
    return char, dot


def _is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


def _is_number(value):
    """A finite int or float (not a bool, NaN or infinity)."""
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and math.isfinite(value))


def _relative(delta):
    """Encode a relative rotation (V-Pot, jog) as a Mackie CC value."""
    steps = max(1, min(15, abs(int(delta))))
    return steps if delta > 0 else 0x40 | steps


class MackieSurface(object):
    """Mackie Control state and translation.

    emit(event) is called with dict events for the web page whenever Logic
    changes something. Methods named client_* return MIDI messages to send to Logic.
    """

    def __init__(self, emit, model=MODEL_MAIN, unit=0):
        self._emit = emit
        self.model = model
        self.header = [0xF0, 0x00, 0x00, 0x66, model]
        # Each unit needs its own serial number; the last character is the unit number.
        self.serial = SERIAL[:-1] + [ord("0") + unit] if unit else list(SERIAL)
        self.logic_online = False
        # Fader positions; None until Logic has told us where a fader is.
        self.faders = [None] * (STRIPS + 1)
        self._last_refresh = 0.0
        self.leds = {}                      # led key -> 0 off, 1 on, 2 blink
        self.lcd = [[" "] * LCD_WIDTH, [" "] * LCD_WIDTH]
        self.vpots = [0] * STRIPS           # raw LED ring values
        self.meters = [0] * STRIPS
        self.timecode = [(" ", False)] * TIMECODE_DIGITS
        self.assign = [" ", " "]

    # ----- state for newly connected pages -----

    def snapshot(self):
        return {
            "t": "state",
            "logic": self.logic_online,
            "faders": list(self.faders),
            "leds": dict(self.leds),
            "lcd": self._lcd_lines(),
            "vpots": list(self.vpots),
            "meters": list(self.meters),
            "tc": self._timecode_text(),
            "assign": "".join(self.assign),
        }

    def _lcd_lines(self):
        return ["".join(self.lcd[0]), "".join(self.lcd[1])]

    def _timecode_text(self):
        out = []
        for char, dot in self.timecode:
            out.append(char)
            if dot:
                out.append(".")
        return "".join(out)

    def _set_online(self):
        if not self.logic_online:
            self.logic_online = True
            self._emit({"t": "logic", "on": True})

    # ----- MIDI from Logic -----

    def from_logic(self, msg):
        """Handle one MIDI message from Logic; returns MIDI replies to send back."""
        if not msg:
            return []
        status = msg[0]
        if status == 0xF0:
            return self._sysex(msg)
        kind = status & 0xF0
        ch = status & 0x0F
        if kind == 0xE0 and len(msg) == 3 and ch <= MASTER:
            self._set_online()
            value = msg[1] | (msg[2] << 7)
            self.faders[ch] = value
            self._emit({"t": "fader", "ch": ch, "v": value})
        elif kind == 0x90 and len(msg) == 3:
            self._set_online()
            self._led(msg[1], msg[2])
        elif kind == 0xB0 and len(msg) == 3:
            self._set_online()
            self._cc(msg[1], msg[2])
        elif kind == 0xD0 and len(msg) == 2:
            self._meter(msg[1])
        return []

    def _led(self, note, velocity):
        button = _NOTE_TO_BUTTON.get(note)
        if button is None:
            return
        value = 2 if velocity == 0x01 else (1 if velocity else 0)
        key = _led_key(*button)
        if self.leds.get(key, 0) != value:
            self.leds[key] = value
            self._emit({"t": "led", "name": button[0], "ch": button[1], "v": value})

    def _cc(self, cc, value):
        if VPOT_RING_CC <= cc < VPOT_RING_CC + STRIPS:
            ch = cc - VPOT_RING_CC
            self.vpots[ch] = value
            self._emit({"t": "vpot", "ch": ch, "v": value})
        elif TIMECODE_CC <= cc < TIMECODE_CC + TIMECODE_DIGITS:
            index = TIMECODE_DIGITS - 1 - (cc - TIMECODE_CC)
            self.timecode[index] = _display_char(value)
            self._emit({"t": "tc", "text": self._timecode_text()})
        elif cc in (ASSIGN_CC, ASSIGN_CC + 1):
            index = 1 if cc == ASSIGN_CC else 0
            self.assign[index] = _display_char(value)[0]
            self._emit({"t": "assign", "text": "".join(self.assign)})

    def _meter(self, data):
        ch = data >> 4
        level = data & 0x0F
        if ch >= STRIPS:
            return
        if level == 0x0E:
            # Overload: the track went over 0 dB (the levels stop at 0 dB). The page keeps it
            # until its peaks are reset, so Logic clearing it (0xF) isn't passed on.
            self._emit({"t": "over", "ch": ch})
            return
        if level > 0x0C:
            return
        self.meters[ch] = level
        self._emit({"t": "meter", "ch": ch, "v": level})

    def _sysex(self, msg):
        if msg[:5] != self.header or len(msg) < 7:
            return []
        command = msg[5]
        body = msg[6:-1]
        if command == 0x00:
            # Device query: reply with serial number and challenge.
            return [self.header + [0x01] + self.serial + CHALLENGE + [0xF7]]
        if command == 0x02:
            # Host's answer to our challenge: accept and confirm the connection.
            self._set_online()
            return [self.header + [0x03] + self.serial + [0xF7]]
        if command == 0x13:
            # Firmware version request.
            return [self.header + [0x14] + [ord(c) for c in FIRMWARE] + [0xF7]]
        if command == 0x12 and body:
            # LCD text: offset, then characters.
            self._set_online()
            offset = body[0]
            for i, code in enumerate(body[1:]):
                pos = offset + i
                if pos >= LCD_WIDTH * 2:
                    break
                self.lcd[pos // LCD_WIDTH][pos % LCD_WIDTH] = chr(code) if 0x20 <= code < 0x7F else " "
            lines = self._lcd_lines()
            self._emit({"t": "lcd", "lines": lines})
        if command == 0x0F:
            # "Go offline": Logic is closing the connection.
            if self.logic_online:
                self.logic_online = False
                self._emit({"t": "logic", "on": False})
        return []

    def refresh_request(self):
        """A "host connection query", as a real surface sends at power-up.

        Logic answers with the handshake and then sends its whole state again:
        fader positions, LEDs and the display. Use it when we do not know
        where a fader is (for example the master, which Logic only sends when
        it moves).
        """
        self._last_refresh = time.time()
        return [self.header + [0x01] + self.serial + CHALLENGE + [0xF7]]

    # ----- events from the web page -----

    def client_button(self, name, down, ch=None):
        if ch is None:
            note = BUTTONS.get(name)
        else:
            first = STRIP_BUTTONS.get(name)
            note = None if first is None or not 0 <= ch < STRIPS else first + ch
        if note is None:
            return []
        return [[0x90, note, 0x7F if down else 0x00]]

    def client_touch(self, ch, down):
        if not 0 <= ch <= MASTER:
            return []
        messages = [[0x90, FADER_TOUCH_NOTE + ch, 0x7F if down else 0x00]]
        if down and self.faders[ch] is None and time.time() - self._last_refresh > 2:
            # The page cannot move a fader whose position it does not know: ask Logic.
            messages += self.refresh_request()
        return messages

    def client_fader(self, ch, value):
        if not 0 <= ch <= MASTER:
            return []
        value = max(0, min(FADER_MAX, int(value)))
        self.faders[ch] = value
        self._emit({"t": "fader", "ch": ch, "v": value})
        return [[0xE0 | ch, value & 0x7F, value >> 7]]

    def client_vpot(self, ch, delta):
        if not 0 <= ch < STRIPS or not delta:
            return []
        return [[0xB0, VPOT_CC + ch, _relative(delta)]]

    def client_jog(self, delta):
        if not delta:
            return []
        return [[0xB0, JOG_CC, _relative(delta)]]

    def client_event(self, event):
        """Dispatch one JSON event from the page; returns MIDI messages for Logic.

        Anything malformed (wrong types, out-of-range channels, missing fields)
        is ignored and returns no messages.
        """
        if not isinstance(event, dict):
            return []
        kind = event.get("t")
        ch = event.get("ch")
        if ch is not None and not _is_int(ch):
            return []
        if kind == "btn":
            name = event.get("name")
            if not isinstance(name, str):
                return []
            return self.client_button(name, bool(event.get("down")), ch)
        if kind == "touch" and ch is not None:
            return self.client_touch(ch, bool(event.get("down")))
        if kind == "fader" and ch is not None:
            value = event.get("v")
            if _is_number(value):
                return self.client_fader(ch, value)
        if kind == "vpot" and ch is not None:
            delta = event.get("d")
            if _is_number(delta):
                return self.client_vpot(ch, delta)
        if kind == "jog":
            delta = event.get("d")
            if _is_number(delta):
                return self.client_jog(delta)
        return []
