"""Which tracks each bus goes to ("Bus 24" is "Reverb"), read from Logic's display.

Logic has a control surface view with every track's input: holding Track shows a menu
over the knobs, and pressing the one under "Input" opens it. An aux there has the bus it
receives. server.py opens it for a moment when someone goes to Sends.
"""

import re

CELL = 7
PER_UNIT = 8
MENU_ITEM = 3             # the knob under "Input"
BUS = re.compile(r"^(?:Bus|B) (\d+)$")
MESSAGE = "Channel Strip parameter"


PLUGIN_SLOT = re.compile(r"^Ins\d+Pl$")   # a cell of Logic's plug-ins list ("Ins4Pl")


def cells(line):
    line = (line or "").ljust(CELL * PER_UNIT)
    return [line[i * CELL:(i + 1) * CELL].strip() for i in range(PER_UNIT)]


def is_text(line):
    """A sentence across the strips, like an alert's "Do you want to save the changes made to...":
    Logic leaves the last character of each strip blank in track names."""
    return any(c != " " for c in (line or "").ljust(CELL * PER_UNIT)[CELL - 1::CELL])


def track_names(lines):
    """The line with the track names that the volume view shows, or None while something is over
    it: a message, an alert, a menu, or the name of the fader or knob being moved."""
    shown = cells(lines[0])
    if is_text(lines[0]):
        return None
    if " parameter: " in lines[0] or "Volume" in shown or "Pan" in shown:
        return None
    # Leaving the plug-ins list, Logic rewrites only some strips: "DMB-Ra St Out Master Ins4Pl".
    if any(PLUGIN_SLOT.match(cell) or cell == "Select" for cell in shown):
        return None
    if not lines[0].strip() and lines[1].strip():
        return None
    return lines[0]


def is_menu(lines):
    """Holding Track shows "Volume Pan TrkFmt Input Output..." on line 2."""
    return cells(lines[1])[MENU_ITEM] == "Input" and not lines[0].strip()


def read(displays, before=None, old=None):
    """{"24": ["Reverb"]}: the tracks that each bus goes to, from every unit's two lines.

    Opening the view puts a message over the first unit's names for two seconds, so `before`
    has the track names from the volume view, and `old` the last result, for without those.
    """
    found = {}
    for unit, lines in enumerate(displays):
        names = cells(lines[0])
        covered = MESSAGE in lines[0]
        for ch, value in enumerate(cells(lines[1])):
            match = BUS.match(value)
            if not match:
                continue
            bus = match.group(1)
            if covered:
                name = cells(before[unit])[ch] if before and before[unit] else None
                if name is None:
                    if old and bus in old:
                        found[bus] = list(old[bus])
                    continue
            else:
                name = names[ch]
            if name:
                found.setdefault(bus, []).append(name)
    return found
