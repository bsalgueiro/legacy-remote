"""Turns a raw MIDI byte stream into complete messages.

CoreMIDI may split a SysEx message across packets, and channel messages may use
running status, so incoming bytes go through this parser before anything else.
"""


def _data_length(status):
    """Number of data bytes that follow a channel status byte."""
    kind = status & 0xF0
    if kind in (0xC0, 0xD0):
        return 1
    return 2


class MidiStreamParser(object):
    def __init__(self):
        self._status = None   # running status for channel messages
        self._data = []
        self._sysex = None    # bytearray while inside a SysEx message

    def feed(self, data):
        """Feed bytes; returns a list of complete messages (each a list of ints)."""
        out = []
        for b in data:
            if b >= 0xF8:
                # Real-time bytes can appear anywhere, even inside SysEx.
                out.append([b])
                continue
            if self._sysex is not None:
                if b == 0xF7:
                    self._sysex.append(b)
                    out.append(list(self._sysex))
                    self._sysex = None
                elif b & 0x80:
                    # A new status byte aborts an unterminated SysEx.
                    self._sysex = None
                else:
                    self._sysex.append(b)
                    continue
                if b == 0xF7:
                    continue
            if b == 0xF0:
                self._sysex = bytearray([b])
                self._status = None
                continue
            if b & 0x80:
                if b >= 0xF0:
                    # Other system common messages are not used by Mackie Control.
                    self._status = None
                    self._data = []
                    continue
                self._status = b
                self._data = []
                continue
            if self._status is None:
                continue  # stray data byte
            self._data.append(b)
            if len(self._data) == _data_length(self._status):
                out.append([self._status] + self._data)
                self._data = []
        return out
