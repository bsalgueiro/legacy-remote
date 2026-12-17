"""What Mackie Control can't reach in Logic: Low Latency Monitoring Mode, the tempo and markers.

Low Latency Monitoring Mode is an item with a check mark in Logic's Record menu, the tempo
a slider in its control bar, and Create Marker an item in its Navigate menu (in a submenu).
(Mackie Control's own Marker button only switches what Rewind and Forward do.) The bridge uses both through macOS Accessibility, in the
background: Logic doesn't come to the front and the mouse isn't touched.

They are found by their English names, so this works with Logic in English. The tempo has to be
shown in the control bar.
"""

import os
import subprocess
import threading
import time

from .errors import MultipleTempos
from .accessibility import (AccessibilityError, NoPermission, CANNOT_COMPLETE, allowed,
                            application, screen_off, set_timeout)

TIMEOUT = 1.5                # seconds to wait for Logic's answers: it may be busy
TEMPO_MIN, TEMPO_MAX = 5.0, 990.0
MAX_STEPS = 250              # more than the longest way, 5 to 990
STEP_WAIT = 0.3              # seconds Logic gets to show a step (it takes about 2 ms)
ALERT_WAIT = 0.25            # ...and to object to it: the new tempo can show before the alert does
MULTIPLE_TEMPOS = "multiple tempo events"      # in Logic's alert, whatever the capitals
# Logic's warning on choosing Write mode: "“Write” mode erases multiple parameters in one go
# without touching anything!" Until its OK is pressed, Logic doesn't answer the surface.
WRITE_MODE = "mode erases multiple parameters"
WRITE_ALERT_WAIT = 2.0       # seconds Logic gets to show it after the Write press
MAX_DEPTH = 8
CREATE_MARKER = "Create Marker"

__all__ = ["LogicMenu", "NoPermission", "TEMPO_MIN", "TEMPO_MAX"]


def _find(element, matches, depth=MAX_DEPTH):
    for child in element.children():
        if matches(child):
            return child
        found = _find(child, matches, depth - 1) if depth > 1 else None
        if found:
            return found
    return None


def _mentions(words):
    """A test for a text that contains the words, whatever the capitals."""
    def test(element):
        if element.get("AXRole") != "AXStaticText":
            return False
        texts = (element.get("AXValue"), element.get("AXTitle"), element.get("AXDescription"))
        return any(isinstance(t, str) and words in t.lower() for t in texts)
    return test


class LogicMenu(object):
    """Calls block, so run them in a thread. They raise NoPermission if macOS says no."""

    def __init__(self):
        self._lock = threading.Lock()
        self._pid = None
        self._found = {}             # controls stay valid until Logic replaces them
        self._checked = False        # looked for an alert during this change of tempo
        set_timeout(TIMEOUT)

    # ----- finding things in Logic -----

    def _logic(self):
        if self._pid:
            try:
                os.kill(self._pid, 0)
            except OSError:
                self._pid = None
                self._found = {}
        if not self._pid:
            result = subprocess.run(["/usr/bin/pgrep", "-x", "Logic Pro( X)?"],
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            pids = result.stdout.split()
            self._pid = int(pids[0]) if pids else None
        return application(self._pid) if self._pid else None

    def _find_low_latency(self, logic):
        bar = logic.get("AXMenuBar")
        for menu in bar.children() if bar else []:
            if menu.get("AXTitle") == "Record":
                return _find(menu, lambda e: (e.get("AXTitle") or "").startswith("Low Latency"), 2)
        return None

    def _find_create_marker(self, logic):
        """Create Marker, in the Navigate menu first (where Logic has it), else in any menu."""
        bar = logic.get("AXMenuBar")
        menus = bar.children() if bar else []
        menus = ([m for m in menus if m.get("AXTitle") == "Navigate"] +
                 [m for m in menus if m.get("AXTitle") != "Navigate"])
        for menu in menus:
            item = _find(menu, lambda e: e.get("AXRole") == "AXMenuItem"
                         and e.get("AXTitle") == CREATE_MARKER, 4)
            if item:
                return item
        return None

    def _find_tempo(self, logic):
        for window in logic.get("AXWindows") or []:
            for part in window.children():
                if part.get("AXDescription") == "Control Bar":
                    slider = _find(part, lambda e: e.get("AXRole") == "AXSlider"
                                   and e.get("AXDescription") == "Tempo")
                    if slider:
                        return slider
        return None

    def _use(self, name, find, use):
        """use(control), or None if it can't be found or Logic doesn't answer."""
        if not allowed():
            raise NoPermission("not allowed in Accessibility")
        with self._lock:
            try:
                logic = self._logic()
                if not logic:
                    return None
                known = self._found.get(name)
                if known:
                    try:
                        return use(known)
                    except AccessibilityError as exc:
                        if exc.code == CANNOT_COMPLETE:
                            return None
                        del self._found[name]        # Logic replaced it: look again
                control = find(logic)
                if not control:
                    return None
                self._found[name] = control
                return use(control)
            except AccessibilityError:
                return None

    # ----- Low Latency Monitoring Mode -----

    def low_latency(self):
        """True, False, or None when unknown (Logic not running, menu not found)."""
        # Asking for the title too tells a replaced item from one without a check mark.
        return self._use("low_latency", self._find_low_latency,
                         lambda item: bool(item.get("AXMenuItemMarkChar"))
                         if item.get("AXTitle") else None)

    def toggle_low_latency(self):
        """Click the menu item; True if the click was sent."""
        def press(item):
            try:
                item.perform("AXPress")
            except AccessibilityError as exc:
                if exc.code != CANNOT_COMPLETE:      # that one: sent, but Logic is still at it
                    raise
            return True
        return self._use("low_latency", self._find_low_latency, press) is True

    # ----- markers -----

    def create_marker(self):
        """Click Create Marker (at the playhead); True if the click was sent."""
        def press(item):
            try:
                item.perform("AXPress")
            except AccessibilityError as exc:
                if exc.code != CANNOT_COMPLETE:
                    raise
            return True
        return self._use("create_marker", self._find_create_marker, press) is True

    # ----- tempo -----

    def screen_off(self):
        """The tempo can't be read now, but that doesn't mean Logic stopped showing it."""
        return screen_off()

    def tempo(self):
        """Beats per minute at the playhead, or None when unknown."""
        value = self._use("tempo", self._find_tempo, lambda slider: slider.get("AXValue"))
        return round(value, 4) if isinstance(value, float) and value > 0 else None

    def set_tempo(self, bpm):
        """Returns the tempo Logic shows afterwards: the nearest it can be moved to.

        Logic's slider can't be set to a value. It only moves in steps: 10 BPM with its
        increment and decrement actions, and 1 BPM towards any value written to it. (Writing
        the value it already has sends it to 5 BPM, so never do that.) Steps keep the decimals,
        so to get from 106.765 to 120 it goes down to the lowest tempo, 5, and up from there:
        all of that takes a few hundredths of a second.

        Raises MultipleTempos if Logic refuses because the project has tempo changes. Logic
        says so in an alert on the Mac, which is closed: the page tells the user instead.
        """
        value = self.tempo()
        if value is None:
            return None
        self._checked = False
        away = abs(bpm - value)
        if abs(away - round(away)) > 0.001 and bpm == round(bpm):
            self._walk(TEMPO_MIN, 0.001)
        self._walk(bpm, 0.5)
        return self.tempo()

    def _walk(self, bpm, near):
        """Step until less than `near` away, or until Logic stops moving."""
        for _ in range(MAX_STEPS):
            value = self.tempo()
            if value is None or abs(bpm - value) < near:
                return
            up = bpm > value
            if abs(bpm - value) >= 9.5:
                step = lambda slider: slider.perform("AXIncrement" if up else "AXDecrement")  # noqa: E731
            else:
                # Any value on that side does, except the one it has.
                step = lambda slider: slider.set_number("AXValue", TEMPO_MAX if up else TEMPO_MIN)  # noqa: E731
            self._use("tempo", self._find_tempo, step)
            if not self._checked:
                self._checked = True
                self._look_for_alert()
            deadline = time.monotonic() + STEP_WAIT
            while self.tempo() == value:
                if time.monotonic() > deadline:
                    return
                time.sleep(0.005)

    def _look_for_alert(self):
        """After the first step only: if Logic took that one, it takes the others."""
        deadline = time.monotonic() + ALERT_WAIT
        while time.monotonic() < deadline:
            if self._close_tempo_alert():
                time.sleep(0.2)              # Logic puts its own tempo back
                raise MultipleTempos(self.tempo())
            time.sleep(0.03)

    def close_write_alert(self):
        """After the page pressed Write (the page asked first): presses OK in Logic's warning
        about Write mode, so that Logic answers the surface again. True if it was there."""
        deadline = time.monotonic() + WRITE_ALERT_WAIT
        while time.monotonic() < deadline:
            if self._close_alert(_mentions(WRITE_MODE)):
                return True
            time.sleep(0.05)
        return False

    def _close_tempo_alert(self):
        """True if Logic's alert about multiple tempos was there."""
        return self._close_alert(_mentions(MULTIPLE_TEMPOS))

    def _close_alert(self, says):
        """Presses OK in the alert whose text passes the test. Never touches another one."""
        with self._lock:
            try:
                logic = self._logic()
                for window in (logic.get("AXWindows") or []) if logic else []:
                    alerts = [window] if window.get("AXSubrole") != "AXStandardWindow" else [
                        part for part in window.children() if part.get("AXRole") == "AXSheet"]
                    for alert in alerts:
                        if _find(alert, says, 3):
                            button = alert.get("AXDefaultButton") or _find(
                                alert, lambda e: e.get("AXRole") == "AXButton"
                                and e.get("AXTitle") == "OK", 3)
                            if button:
                                button.perform("AXPress")
                            return True
            except AccessibilityError:
                pass                         # busy, or the window closed meanwhile
        return False
