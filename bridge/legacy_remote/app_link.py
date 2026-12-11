"""Talks to the Mac app that runs the bridge (--app), one JSON object per line.

On stdout: {"event": "status", ...} whenever something in it changes, "log" for messages,
"permission" when Low Lat or the tempo was used but macOS doesn't allow it yet, and "error" when the
bridge can't start. On stdin: {"cmd": "accessibility", "allowed": true|false},
{"cmd": "theme", "name": "grey"|"dark"}: the colors of every page, {"cmd": "pause", "on": true|false}:
whether the devices are kept from controlling Logic, and {"cmd": "new_code"}: a new pairing code, and every device has to pair again. When stdin closes, the app is gone, and the bridge
stops too.
"""

import asyncio
import json
import os
import signal
import sys
import threading

from . import __version__

STATUS_INTERVAL = 0.5        # seconds between checks for something new to show
ADDRESS_INTERVAL = 10.0      # the Mac may join another network while the bridge runs


class AppLink(object):
    def __init__(self, out=None, source=None, stop=None):
        self.out = out or sys.stdout
        self.source = source or sys.stdin
        self._stop = stop or (lambda: os.kill(os.getpid(), signal.SIGTERM))
        self._lock = threading.Lock()
        self.bridge = None
        self.pairing = None
        self._answer = None          # set after a command, to show what it did at once

    def emit(self, event, **fields):
        fields["event"] = event
        with self._lock:
            try:
                self.out.write(json.dumps(fields) + "\n")
                self.out.flush()
            except (OSError, ValueError):
                pass                     # the app is gone; closing stdin stops the bridge

    def log(self, text):
        self.emit("log", text=str(text))

    def status(self, addresses, port):
        from .pairing import format_code
        return {"version": __version__,
                "addresses": ["http://%s:%d" % (a, port) for a in addresses],
                "code": format_code(self.pairing.code) if self.pairing else None,
                "paired": len(self.pairing.devices) if self.pairing else 0,
                "connected": len(self.bridge.clients),
                "paused": self.bridge.paused,
                "strips": 8 * len(self.bridge.units)}

    async def run(self, bridge, pairing, port, get_addresses):
        """Report the status until cancelled."""
        self.bridge, self.pairing = bridge, pairing
        loop = asyncio.get_event_loop()
        self._answer = asyncio.Event()
        threading.Thread(target=self._read, args=(loop,), daemon=True).start()
        addresses, checked, shown = [], None, None
        while True:
            if checked is None or loop.time() - checked >= ADDRESS_INTERVAL:
                addresses = await loop.run_in_executor(None, get_addresses)
                checked = loop.time()
            status = self.status(addresses, port)
            if status != shown:
                shown = status
                self.emit("status", **status)
            try:
                await asyncio.wait_for(self._answer.wait(), STATUS_INTERVAL)
            except asyncio.TimeoutError:
                pass
            self._answer.clear()

    def _read(self, loop):
        try:
            for line in self.source:
                loop.call_soon_threadsafe(self.handle, line)
        except (OSError, ValueError, RuntimeError):
            pass
        self._stop()

    def handle(self, line):
        try:
            message = json.loads(line)
            cmd = message.get("cmd")
        except (ValueError, AttributeError):
            return
        if cmd == "accessibility":
            self.bridge.allow_menu(message.get("allowed") is True)
        elif cmd == "theme":
            self.bridge.set_theme(message.get("name"))
        elif cmd == "pause":
            self.bridge.set_paused(message.get("on") is True)
            if self._answer:
                self._answer.set()
        elif cmd == "new_code" and self.pairing:
            count = self.pairing.start_over()
            self.log("New pairing code. Forgot %d paired device%s." % (count, "" if count == 1 else "s"))
            self.bridge.disconnect_all()
