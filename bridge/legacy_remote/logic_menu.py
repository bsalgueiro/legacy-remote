"""Logic settings that Mackie Control can't reach, through Logic's menus.

Low Latency Monitoring Mode has no Mackie Control button, so the bridge clicks
it in Logic's Record menu and reads its check mark, with macOS UI scripting
(osascript and System Events). That needs the app running the bridge (usually
Terminal) to be allowed under System Settings → Privacy & Security →
Accessibility; macOS asks the first time.

The menu is found by its English name, so this works with Logic in English.
"""

import subprocess

LOGIC = 'first process whose bundle identifier is "com.apple.logic10"'
MENU = 'menu 1 of menu bar item "Record" of menu bar 1'
ITEM = 'first menu item of %s whose name starts with "Low Latency"' % MENU

READ = """
tell application "System Events"
  if not (exists (%(logic)s)) then return "absent"
  tell %(logic)s
    set mark to value of attribute "AXMenuItemMarkChar" of (%(item)s)
    if mark is missing value or mark is "" then return "off"
    return "on"
  end tell
end tell
""" % {"logic": LOGIC, "item": ITEM}

# A menu click through System Events can take seconds to return, so don't wait for
# it. Logic itself may take several seconds to switch the mode; the bridge reads
# the check mark again later to confirm.
TOGGLE = """
tell application "System Events"
  if not (exists (%(logic)s)) then return "absent"
  ignoring application responses
    tell %(logic)s to click (%(item)s)
  end ignoring
  return "done"
end tell
""" % {"logic": LOGIC, "item": ITEM}

PERMISSION_HINTS = ("-1719", "-25211", "-1743", "assistive", "not allowed", "not authorized")


class NoPermission(Exception):
    """macOS doesn't allow the bridge to use Logic's menus (Accessibility)."""


class LogicMenu(object):
    """Reads and toggles Low Latency Monitoring Mode. Calls block: run them in a thread."""

    def _run(self, script):
        try:
            result = subprocess.run(["osascript", "-e", script], capture_output=True,
                                    text=True, timeout=5)
        except (OSError, subprocess.TimeoutExpired):
            return None
        if result.returncode != 0:
            if any(h in result.stderr for h in PERMISSION_HINTS):
                raise NoPermission(result.stderr.strip())
            return None          # Logic busy, menu not found, ...
        return result.stdout.strip()

    def low_latency(self):
        """True, False, or None when unknown (Logic not running, menu not found)."""
        answer = self._run(READ)
        return {"on": True, "off": False}.get(answer)

    def toggle_low_latency(self):
        """Click the menu item; True if the click was sent."""
        return self._run(TOGGLE) == "done"
