"""Serves the web surface and relays events between connected pages and Logic.

Everything runs on one asyncio loop: MIDI from CoreMIDI's thread is handed over
with call_soon_threadsafe, so the Mackie state is only touched from the loop.
"""

import asyncio
import json
import mimetypes
import os
import time
import urllib.parse

from . import __version__
from . import inputs
from .mutesolo import MuteSolo, lit
from .mackie import MackieSurface, MODEL_MAIN, MODEL_EXTENDER
from .pairing import COOKIE, cookie_tokens, is_local_address
from .errors import MultipleTempos, NoPermission
from .websocket import (WebSocket, ConnectionClosed, ProtocolError, CLOSE_NOT_PAIRED,
                        handshake_response, valid_key)

FLUSH_INTERVAL = 0.025   # seconds between batched updates to pages

# Limits, so that no request (broken or hostile) can wedge the bridge.
MAX_HEADER_BYTES = 16384
MAX_HEADERS = 100
MAX_BODY_BYTES = 1024    # the pairing form is the only request with a body
MAX_FILE_BYTES = 8 * 1024 * 1024
REQUEST_TIMEOUT = 10.0   # seconds to send the request headers (and body)
IDLE_TIMEOUT = 120.0     # pages ping every 5 s; silent connections are closed
MAX_CONNECTIONS = 128    # open sockets at once
MAX_PER_ADDRESS = 24     # ...and from one device, besides its open pages (a browser uses about 6)
MAX_CLIENTS = 32         # connected pages at once
MAX_EVENTS_PER_MESSAGE = 100
EVENT_RATE = 1000.0      # events a second a page may send on average...
EVENT_BURST = 2000.0     # ...and in a burst
LOG_RATE = 0.5           # page error reports a second, after a burst of
LOG_BURST = 20.0
WARN_INTERVAL = 60.0     # the same problem is logged at most once a minute
LOGIC_POLL = 1.0         # seconds between checks of Logic's Low Latency mode and tempo
TEMPO_MIN, TEMPO_MAX = 5.0, 990.0    # what Logic accepts
TEMPO_MISSES = 3         # readings in a row without a tempo before the pages hide it
DISPLAY_EVENTS = ("lcd", "vpot", "assign")     # what Logic uses to show its alerts (see _hold_display)
DISPLAY_QUIET = 0.4      # seconds the displays must stay as they were, to call the alert gone
DISPLAY_WAIT = 2.5       # ...and how long to wait for that at most
MUTES_BACK = 0.8         # seconds until Logic's real Mute lights are back (see _hold_mutes)
KEY_GAP = 0.06            # seconds the bridge holds a button it presses, and waits before the next
MUTES_LOOK = 0.15         # seconds after a Mute or Solo light changed until "All" follows
INPUTS_AGE = 30.0         # seconds until the tracks' inputs are read again (see _read_inputs)
INPUTS_RETRY = 5.0        # ...sooner if that failed
MENU_PRESS = 0.12         # seconds Logic's menus must be there before they take a press
NAMES_STABLE = 0.15       # seconds the track names must stay, to be remembered
NAMES_COVERED = 2.6       # ...or this long, if it may be a message over some of the names
NAMES_COVERED_CELLS = 3
CLOSED_WAIT = 1.0         # seconds without a view or track names, to call Logic's project closed
VIEW_WAIT = 1.0           # seconds after Logic's first answer, to see which view it's in
INPUTS_READ = 0.8         # ...and at most this long for the inputs to be there
INPUTS_WAIT = 0.5         # ...and how long Logic gets for each step of it
LOW_LATENCY_GRACE = 15.0 # seconds Logic gets to switch the mode after a tap
THEMES = ("grey", "dark")    # the first is the default
MENU_HELP = ("Low Latency Mode and Tempo: macOS doesn't let the bridge use Logic's controls. In System "
             "Settings → Privacy & Security → Accessibility, allow the app running the bridge "
             "(usually Terminal), then try again.")


PLACEHOLDER_PAGE = b"""<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Legacy Remote</title></head>
<body style="font-family:sans-serif;padding:2em">
<h1>Legacy Remote bridge is running</h1>
<p>The control surface page has not been built yet.</p>
</body></html>
"""


def _event_key(event):
    """Key used to coalesce events: a newer event with the same key replaces the older one."""
    kind = event["t"]
    unit = event.get("u", 0)
    if kind in ("fader", "vpot", "meter", "over"):
        return "%s:%s:%s" % (kind, unit, event["ch"])
    if kind == "led":
        return "led:%s:%s:%s" % (unit, event["name"], event["ch"])
    if kind in ("lcd", "names"):
        return "%s:%s" % (kind, unit)
    return kind


class Client(object):
    def __init__(self, ws, address):
        self.ws = ws
        self.address = address
        self.held = set()   # (unit, status, note) to release if the page disconnects
        self.pending = {}   # updates waiting to be sent, newest per item
        self.sending = False
        self._events = _Bucket(EVENT_RATE, EVENT_BURST)
        self._logs = _Bucket(LOG_RATE, LOG_BURST)

    def allow_event(self):
        return self._events.take()

    def allow_log(self):
        return self._logs.take()


class _Bucket(object):
    """Token bucket: allows `rate` a second on average, `burst` at once."""

    def __init__(self, rate, burst):
        self.rate = rate
        self.burst = burst
        self.level = burst
        self.time = time.monotonic()

    def take(self):
        now = time.monotonic()
        self.level = min(self.burst, self.level + (now - self.time) * self.rate)
        self.time = now
        if self.level < 1:
            return False
        self.level -= 1
        return True


class Unit(object):
    """One Mackie unit: the main Mackie Control (index 0) or an extender (1, 2, ...)."""

    def __init__(self, index, queue):
        self.index = index
        model = MODEL_MAIN if index == 0 else MODEL_EXTENDER

        def emit(event):
            event["u"] = index
            queue(event)

        self.surface = MackieSurface(emit, model=model, unit=index)
        self.port = None


class Bridge(object):
    """midi_factory(unit_index, on_message) returns a port with send() and close().

    logic_menu (optional) reads and changes what Mackie Control can't reach: Logic's Low
    Latency Monitoring Mode and tempo; see logic_menu.LogicMenu.

    pairing (optional, a pairing.Pairing): only paired devices may open the surface.
    Without it, any device that can reach the bridge may. Unless allow_any_address
    is set, only loopback and local network addresses can connect at all.

    on_no_permission() (optional) is called, instead of logging how to fix it, when macOS
    doesn't let the bridge use Logic's menus.
    """

    def __init__(self, web_dir, midi_factory, log=print, debug=False, extenders=0,
                 logic_menu=None, pairing=None, allow_any_address=False, on_no_permission=None):
        self.web_dir = os.path.realpath(web_dir)
        self.theme = THEMES[0]       # the pages' colors, see set_theme
        self.paused = False          # True: the pages can't control Logic, see set_paused
        self.beta = False            # True in Legacy Remote Beta Features: its pages say so
        self.pairing = pairing
        self.allow_any_address = allow_any_address
        self._warned = {}
        self._connections = 0
        self._addresses = {}         # address -> its open sockets
        self.log = log
        self.debug = debug
        self.units = [Unit(i, self._queue) for i in range(1 + extenders)]
        self.clients = set()
        self._midi_factory = midi_factory
        self.loop = None
        self._flusher = None
        self.menu = logic_menu
        self.menu_allowed = True     # False: don't try, macOS would refuse (see allow_menu)
        self._menu_refused = False   # macOS refused the last time (without the app to tell)
        self._menu_shown = None      # what the pages were last told (Marker, Low Lat)
        self._on_no_permission = on_no_permission
        self.low_latency = None      # True / False, None while unknown
        self.tempo = None            # beats per minute, None while unknown
        self._tempo_wanted = None    # the newest tempo a page asked for, until it's sent
        self._tempo_busy = False
        self._tempo_missed = 0
        self._holds = 0
        self._held = None            # display updates held back from the pages, newest per item
        self._held_mutes = None      # ...and Mute lights
        self._mutes_timer = None
        self.inputs = {}             # bus number -> names of the tracks it goes to
        self._inputs_next = 0.0      # when to read them again
        self._names = [None] * len(self.units)       # each unit's track names, from the volume view
        self._names_look = [0] * len(self._names)    # counts each unit's displays, see _remember_names
        self._view_checked = False   # see _start_in_volume
        self._waiting = None         # what the pages pressed meanwhile
        self._mutesolo = MuteSolo()
        self._mutesolo_busy = False
        self._mutesolo_timer = None
        self._all_lit = {"unmute_all": 0, "solo_any": 0}
        self._menu_busy = False
        self._menu_warned = False
        self._watcher = None
        self._expect = None          # (state, deadline) after a tap, until Logic shows it

    @property
    def surface(self):
        return self.units[0].surface

    @property
    def port(self):
        return self.units[0].port

    # ----- lifecycle -----

    async def start(self, host, port):
        self.loop = asyncio.get_event_loop()
        for unit in self.units:
            unit.port = self._midi_factory(unit.index, self._midi_callback(unit.index))
            # If Logic is already running it will not repeat the handshake on its own:
            # ask, so it sends every fader position (the master included) again.
            unit.port.send(unit.surface.refresh_request())
        self._flusher = self.loop.create_task(self._flush_loop())
        if self.menu:
            self._watcher = self.loop.create_task(self._watch_logic())
        return await asyncio.start_server(self._handle, host, port, limit=MAX_HEADER_BYTES)

    def close(self):
        if self._flusher:
            self._flusher.cancel()
        if self._watcher:
            self._watcher.cancel()
        for timer in (self._mutes_timer, self._mutesolo_timer):
            if timer:
                timer.cancel()
        for unit in self.units:
            if unit.port:
                unit.port.close()

    # ----- MIDI -----

    def _midi_callback(self, index):
        def from_thread(msg):
            self.loop.call_soon_threadsafe(self.handle_midi, msg, index)
        return from_thread

    def handle_midi(self, msg, unit=0):
        u = self.units[unit]
        try:
            replies = u.surface.from_logic(msg)
            if replies:
                u.port.send(replies)
        except Exception as exc:
            self._warn("midi", "Ignored a MIDI message the bridge couldn't handle: %r" % exc)

    def _send_midi(self, unit, messages, client=None):
        if not messages:
            return
        if client is not None:
            for msg in messages:
                if msg[0] == 0x90:
                    key = (unit, msg[0], msg[1])
                    if msg[2]:
                        client.held.add(key)
                    else:
                        client.held.discard(key)
        self.units[unit].port.send(messages)

    def snapshot(self):
        main = self.surface.snapshot()
        units = []
        for unit in self.units:
            snap = unit.surface.snapshot()
            units.append({"faders": snap["faders"], "leds": dict(snap["leds"]), "lcd": snap["lcd"],
                          "vpots": snap["vpots"], "meters": snap["meters"]})
        if self.low_latency:
            units[0]["leds"]["low_latency"] = 1
        units[0]["leds"].update(self._all_lit)
        return {"t": "state", "logic": main["logic"], "tc": main["tc"], "assign": main["assign"],
                "tempo": self.tempo, "inputs": self.inputs, "names": self._names, "units": units, "theme": self.theme,
                "paused": self.paused, "menu": self.menu_ok(), "version": __version__}

    def _mark_page(self, body):
        """index.html as served: the theme, and in the beta its name, icon and Beta stamp.

        Done on the server, from the start, so that the page doesn't flash, the pairing screen has
        them too, and old browsers need no script for it.
        """
        if self.theme != THEMES[0]:
            body = body.replace(b"<html>", b'<html class="%s">' % self.theme.encode(), 1)
        if self.beta:
            # On <body>: the page sets <html>'s class to the theme alone, and the plug-in views
            # read it as exactly "dark".
            body = body.replace(b"<body>", b'<body class="beta">', 1)
            body = body.replace(b"<title>Legacy Remote</title>", b"<title>%s</title>" % BETA_NAME, 1)
            body = body.replace(b'name="apple-mobile-web-app-title" content="Legacy Remote"',
                                b'name="apple-mobile-web-app-title" content="%s"' % BETA_HOME_SCREEN_NAME, 1)
            body = body.replace(b'href="icon.png"', b'href="icon-beta.png"')
        return body

    def set_theme(self, name):
        """The colors of every page, one of THEMES (web/style.css has them)."""
        if name in THEMES and name != self.theme:
            self.theme = name
            self._queue({"t": "theme", "v": name})

    def set_paused(self, paused):
        """While paused, the pages stay connected and follow Logic, but nothing they send reaches it."""
        if paused == self.paused:
            return
        self.paused = paused
        if paused:
            for client in self.clients:
                self._release(client)
        self.log("Devices paused: they can't control Logic." if paused else
                 "Devices resumed: they can control Logic again.")
        self._queue({"t": "paused", "v": paused})

    # ----- Low Latency Monitoring Mode and tempo (through Logic's own controls) -----

    def menu_ok(self):
        """The pages show Marker and Low Lat only while the bridge can use Logic's menus."""
        return bool(self.menu) and self.menu_allowed and not self._menu_refused

    def _tell_menu(self):
        ok = self.menu_ok()
        if ok != self._menu_shown:
            self._menu_shown = ok
            self._queue({"t": "menu", "v": ok})

    def allow_menu(self, allowed):
        """The app knows whether macOS allows the menus, so the bridge needn't find out."""
        self.menu_allowed = allowed
        self._menu_warned = False
        self._menu_refused = False
        self._tell_menu()
        if not allowed:
            # Nothing follows Logic's any more: don't leave the last ones on the pages.
            self._expect = None
            if self.low_latency:
                self._queue({"t": "led", "u": 0, "name": "low_latency", "ch": None, "v": 0})
            self.low_latency = None
            self._show_tempo(None)

    async def _menu_call(self, fn):
        """Run a blocking LogicMenu call in a thread; None if it can't tell."""
        try:
            state = await self.loop.run_in_executor(None, fn)
        except NoPermission:
            if not self._menu_refused:
                self._menu_refused = True
                self._tell_menu()
            if not self._menu_warned:
                self._menu_warned = True
                if self._on_no_permission:
                    self._on_no_permission()
                else:
                    self.log(MENU_HELP)
            return None
        self._menu_warned = False
        if self._menu_refused:
            self._menu_refused = False
            self._tell_menu()
        return state if self.menu_allowed else None     # it may have been removed meanwhile

    async def _create_marker(self):
        if await self._menu_call(self.menu.create_marker) is not True and not self._menu_refused:
            self._warn("marker", "Could not add a marker: Create Marker wasn't found in Logic's menus.")

    async def _close_write_alert(self):
        await self._menu_call(self.menu.close_write_alert)

    def _set_low_latency(self, state):
        if state is None or state == self.low_latency or not self.menu_allowed:
            return
        self.low_latency = state
        self._queue({"t": "led", "u": 0, "name": "low_latency", "ch": None, "v": 1 if state else 0})

    async def _toggle_low_latency(self):
        if self._menu_busy:
            return
        if not self.menu_allowed:
            if self._on_no_permission:
                self._on_no_permission()
            return
        if self._on_no_permission:
            self._menu_warned = False    # the app answers every tap; the log once is enough
        self._menu_busy = True
        try:
            before = self.low_latency
            if before is None:
                before = await self._menu_call(self.menu.low_latency)
                if before is None:
                    return
                self.low_latency = before
            # Logic can take several seconds to switch: show the change right away,
            # and let the watcher confirm it.
            self._set_low_latency(not before)
            if await self._menu_call(self.menu.toggle_low_latency):
                self._expect = (not before, self.loop.time() + LOW_LATENCY_GRACE)
            else:
                self._set_low_latency(before)      # the click didn't go through
        finally:
            self._menu_busy = False

    async def _check_low_latency(self):
        state = await self._menu_call(self.menu.low_latency)
        if self._expect:
            wanted, deadline = self._expect
            if state != wanted and self.loop.time() < deadline:
                return                  # Logic is still switching
            self._expect = None
        self._set_low_latency(state)

    def _show_tempo(self, bpm):
        if bpm != self.tempo:
            self.tempo = bpm
            self._queue({"t": "tempo", "v": bpm})

    async def _read_tempo(self):
        tempo = await self._menu_call(self.menu.tempo)
        if self._tempo_busy:
            return
        if tempo is None and self.surface.logic_online and not self._menu_warned:
            # Keep the last one while the Mac's screen is off, as Logic's window can't be read then,
            # and for a moment in any case: Logic may be busy, or the screen just back on.
            if self.menu.screen_off():
                self._tempo_missed = 0
                return
            self._tempo_missed += 1
            if self._tempo_missed < TEMPO_MISSES:
                return
        self._tempo_missed = 0
        self._show_tempo(tempo)

    async def _change_tempo(self, bpm, client):
        """Only the newest request counts, so quick taps don't queue up behind Logic."""
        if not self.menu_allowed:
            if self._on_no_permission:
                self._on_no_permission()
            return
        self._tempo_wanted = bpm
        if self._tempo_busy:
            return
        self._tempo_busy = True
        before = self._hold_display()
        try:
            while self._tempo_wanted is not None:
                wanted, self._tempo_wanted = self._tempo_wanted, None
                refused = False
                try:
                    result = await self._menu_call(lambda: self.menu.set_tempo(wanted))
                except MultipleTempos as exc:
                    result, refused = exc.tempo, True
                    self._tempo_wanted = None        # the next ones would be refused too
                    client.pending["tempo_refused"] = {"t": "tempo_refused", "reason": "multiple"}
                if result is None and self.menu.screen_off() and not self._menu_warned:
                    result = self.tempo
                    client.pending["tempo_refused"] = {"t": "tempo_refused", "reason": "screen"}
                if self._tempo_wanted is None:
                    # Always answer, also when nothing changed: the page shows what it asked for.
                    self.tempo = result
                    self._queue({"t": "tempo", "v": result})
                if refused:
                    await self._display_back(before)
        finally:
            self._tempo_busy = False
            self._release_display()

    # Logic also shows an alert on the control surface: its text over the track names and values,
    # and the knobs for its buttons. One that the bridge causes and closes itself would only make
    # the pages flicker, so they don't get to see it.

    def _faders_are_sends(self):
        return self.surface.snapshot()["assign"].startswith("D")

    def _display_state(self):
        snaps = [unit.surface.snapshot() for unit in self.units]
        return [(snap["lcd"], snap["vpots"], snap["assign"]) for snap in snaps]

    def _hold_display(self):
        self._holds += 1
        if self._held is None:
            self._held = {}
        return self._display_state()

    def _release_display(self):
        self._holds -= 1
        if self._holds:
            return          # someone else still needs it (a tempo change while the inputs are read)
        held, self._held = self._held, None
        for event in (held or {}).values():
            self._queue(event)

    # While a plug-in is switched on or off from a page, Logic uses the Mute lights for the plug-ins'
    # bypass ("PM" on the two-letter display) and then lights them all for a moment before the real
    # ones come back. The pages only get what's true afterwards.

    def _hold_mutes(self, assign):
        if assign == "PM":
            if self._held_mutes is None:
                self._held_mutes = {}
            if self._mutes_timer:
                self._mutes_timer.cancel()
                self._mutes_timer = None
        elif self._held_mutes is not None and not self._mutes_timer:
            self._mutes_timer = self.loop.call_later(MUTES_BACK, self._release_mutes)

    def _release_mutes(self):
        if self._mutes_timer:
            self._mutes_timer.cancel()
            self._mutes_timer = None
        held, self._held_mutes = self._held_mutes, None
        for event in (held or {}).values():
            self._queue(event)

    async def _display_back(self, before):
        """Wait until Logic has put its displays back as they were."""
        start = same_since = self.loop.time()
        while self.loop.time() - start < DISPLAY_WAIT:
            await asyncio.sleep(FLUSH_INTERVAL)
            if self._display_state() != before:
                same_since = self.loop.time()
            elif self.loop.time() - same_since >= DISPLAY_QUIET:
                return
        self._warn("display", "Logic's displays didn't go back to what they showed before its alert.")

    async def _watch_logic(self):
        """Follow changes made in Logic itself, while a page is connected."""
        while True:
            await asyncio.sleep(LOGIC_POLL)
            if not self.clients or not self.menu_allowed or self._menu_warned:
                continue
            try:
                if not self._menu_busy:
                    await self._check_low_latency()
                if not self._tempo_busy and not self._menu_warned:
                    await self._read_tempo()
            except Exception as exc:     # keep following after one bad read
                self._warn("logic", "Could not read Logic's controls: %r" % exc)

    # ----- Mute and Solo for all the tracks -----

    def _surfaces(self):
        return [unit.surface for unit in self.units]

    def _look_at_mutes(self):
        if self._mutesolo_timer is None:
            self._mutesolo_timer = self.loop.call_later(MUTES_LOOK, self._mutes_changed)

    def _mutes_changed(self):
        self._mutesolo_timer = None
        # (In the Sends view those lights are the sends' own, and held mutes are the plug-ins'.)
        if self._faders_are_sends() or self._held_mutes is not None:
            return
        now = self.loop.time()
        self._mutesolo.update(self._surfaces(), now)
        for name, on in (("solo_any", self._mutesolo.soloed), ("unmute_all", self._mutesolo.muted(now))):
            value = 1 if on else 0
            if self._all_lit[name] != value:
                self._all_lit[name] = value
                self._queue({"t": "led", "u": 0, "name": name, "ch": None, "v": value})
        if self._mutesolo.unsure(now):
            self._look_at_mutes()

    async def _tap(self, name, strip=None):
        """A press as long as a finger's."""
        unit, ch = strip or (0, None)
        for down in (True, False):
            self._send_midi(unit, self.units[unit].surface.client_event(
                {"t": "btn", "name": name, "ch": ch, "down": down}))
            await asyncio.sleep(KEY_GAP)

    async def _mute_solo(self, action):
        if self._mutesolo_busy or self._faders_are_sends():
            return
        self._mutesolo_busy = True
        try:
            self._mutesolo.update(self._surfaces(), self.loop.time())
            await (self._unmute_all() if action == "unmute_all" else self._toggle_solo())
        except Exception as exc:
            self._warn("mutesolo", "Could not change the tracks' Mute or Solo: %r" % exc)
        finally:
            self._mutesolo_busy = False

    async def _unmute_all(self):
        while self._mutesolo.unsure(self.loop.time()) and not self._mutesolo.muted(self.loop.time()):
            await asyncio.sleep(MUTES_LOOK)         # flashing, or only just muted?
            if self._faders_are_sends():
                return
            self._mutesolo.update(self._surfaces(), self.loop.time())
        muted = self._mutesolo.muted(self.loop.time())
        self.log("Unmute all: %d muted." % len(muted))
        if not muted:
            return
        # With Option, one strip's Mute is for every strip. Only with one that's lit: with
        # another, it could mute them all.
        def option(down):
            return self.surface.client_event({"t": "btn", "name": "option", "down": down})
        self._send_midi(0, option(True))
        try:
            await asyncio.sleep(KEY_GAP)
            await self._tap("mute", muted[0])
        finally:
            self._send_midi(0, option(False))

    async def _toggle_solo(self):
        """Clear the solos, or bring the last ones back. Each with its own button, like a finger would."""
        def is_lit(strip):
            return bool(self.units[strip[0]].surface.leds.get("solo%d" % strip[1]))

        clear = bool(self._mutesolo.soloed)
        strips = list(self._mutesolo.last) or lit(self._surfaces(), "select")[:1]
        self.log("Solo: %s %s." % ("clearing" if clear else "bringing back" if self._mutesolo.last else
                                   "nothing to bring back, so the selected track:", strips))
        for strip in strips:
            # It may have changed along with another one, in a group.
            if is_lit(strip) == clear and not self._faders_are_sends():
                await self._tap("solo", strip)
        self._mutesolo.last = strips

    # ----- which track each bus goes to -----

    def _inputs_wanted(self, event):
        """Someone goes to Sends: the moment to read them, as the view changes anyway."""
        if event.get("t") != "btn" or event.get("name") != "send" or not event.get("down"):
            return False
        if self._held is not None or self.surface.snapshot()["assign"][:1] in ("S", "D", ""):
            return False
        return self.loop.time() >= self._inputs_next

    def _remember_names(self, unit):
        """The pages use these in every other view: Logic doesn't show them in Sends and Plug-ins,
        and blanks or covers them for a moment whenever the view changes."""
        lines = self.units[unit].surface.snapshot()["lcd"]
        self._names_look[unit] += 1
        look = self._names_look[unit]
        names = inputs.track_names(lines)
        if names is None or names == self._names[unit]:
            return
        # Logic also writes over the names for two seconds, like "Solo" and "Soloed" when that's
        # pressed, with nothing that tells it from a name. So one that replaces only a few has to
        # stay longer than that.
        wait = NAMES_STABLE
        if (self._names[unit] or "").strip():
            changed = [a for a, b in zip(inputs.cells(names), inputs.cells(self._names[unit])) if a != b]
            # (Several tracks at once: the same word on each.)
            if len(changed) <= NAMES_COVERED_CELLS or len(set(changed) - {""}) == 1:
                wait = NAMES_COVERED

        def still():
            if (self._names_look[unit] == look if wait == NAMES_COVERED else
                    self.units[unit].surface.snapshot()["lcd"] == lines):
                if self.surface.snapshot()["assign"] == "PN" and names != self._names[unit]:
                    self._names[unit] = names
                    self._queue({"t": "names", "u": unit, "v": names})

        self.loop.call_later(wait, still)

    def _forget_names(self):
        """Without a project, Logic blanks the view's two letters and its displays (or they say
        "Logic Pro -"): the closed project's names must not stay on the pages."""
        shown = [surface.snapshot()["lcd"][0].strip() for surface in self._surfaces()]
        if self.surface.snapshot()["assign"].strip(" @") or any(
                text and not text.startswith("Logic Pro") for text in shown):
            return
        for unit, names in enumerate(self._names):
            if names is not None:
                self._names[unit] = None         # so that the next project's are taken at once
                self._queue({"t": "names", "u": unit, "v": " " * inputs.CELL * inputs.PER_UNIT})

    def _start_in_volume(self):
        """Logic keeps its view when the bridge restarts. In any but the volume view it doesn't show
        the track names, and nothing here knows them yet: so go there."""
        view = self.surface.snapshot()["assign"]
        if len(view) == 2 and view != "PN" and view[1] not in "_ " and self._waiting is None:
            for down in (True, False):
                self._send_midi(0, self.surface.client_event({"t": "btn", "name": "pan", "down": down}))

    async def _logic_shows(self, test):
        """Wait until the first unit's display passes the test; False if it doesn't in time."""
        start = self.loop.time()
        while not test(self.surface.snapshot()):
            if self.loop.time() - start > INPUTS_WAIT:
                return False
            await asyncio.sleep(0.01)
        return True

    async def _read_inputs(self):
        """Open Logic's view of the tracks' inputs, read it, and only then pass on what the
        pages pressed. Their displays are held back, so they never see that view."""
        def press(name, down, ch=None):
            self._send_midi(0, self.surface.client_event({"t": "btn", "name": name, "ch": ch, "down": down}))

        self._inputs_next = self.loop.time() + INPUTS_RETRY
        self._hold_display()
        found = {}
        try:
            press("track", True)
            try:
                opened = await self._logic_shows(lambda snap: inputs.is_menu(snap["lcd"]))
                if opened:
                    await asyncio.sleep(MENU_PRESS)
                    press("vpot", True, inputs.MENU_ITEM)
                    await asyncio.sleep(KEY_GAP)
                    press("vpot", False, inputs.MENU_ITEM)
                    opened = await self._logic_shows(lambda snap: not inputs.is_menu(snap["lcd"]))
                if opened:
                    # Read it with Track still held: Logic draws it again when that's let go. The
                    # units follow one after the other, so wait until they stop changing.
                    last, since, start = None, self.loop.time(), self.loop.time()
                    while self.loop.time() - start < INPUTS_READ and (not found or self.loop.time() - since < 0.1):
                        await asyncio.sleep(0.01)
                        now = [surface.snapshot()["lcd"] for surface in self._surfaces()]
                        if now != last:
                            last, since = now, self.loop.time()
                            found = inputs.read(now, self._names, self.inputs)
            finally:
                press("track", False)
            await asyncio.sleep(KEY_GAP)
            if opened:
                if found:
                    self._inputs_next = self.loop.time() + INPUTS_AGE
                self.log("Read which tracks %d buses go to." % len(found) if found else
                         "No buses in Logic's tracks' inputs: %r" % (self.units[0].surface.snapshot()["lcd"],))
                if found != self.inputs:
                    self.inputs = found
                    self._queue({"t": "inputs", "v": found})
            else:
                self._warn("inputs", "Logic didn't show the tracks' inputs, so sends show bus numbers. Its "
                           "display: %r %r" % (self.surface.snapshot()["assign"], self.surface.snapshot()["lcd"]))
        except Exception as exc:
            self._warn("inputs", "Could not read the tracks' inputs: %r" % exc)
        finally:
            waiting, self._waiting = self._waiting, None
            for client, event in waiting or []:
                if client in self.clients:
                    self._handle_event(client, event, [])
            # Let go of the pages' displays once Logic is in the view they asked for.
            await self._logic_shows(lambda snap: snap["assign"][:1] not in "CT" and snap["assign"][1:] != "_")
            self._release_display()

    # ----- updates to pages -----

    def _queue(self, event):
        if self.debug and event["t"] not in ("meter", "tc"):
            # Meters and the clock change many times a second: leave them out.
            self.log("Logic -> pages: %s" % json.dumps(event, separators=(",", ":")))
        key = _event_key(event)
        if event["t"] == "assign" and not event.get("u"):
            self._hold_mutes(event["text"])
            if event["text"] == "PN":
                for unit in range(len(self.units)):
                    self._remember_names(unit)
            elif not event["text"].strip(" @"):
                self.loop.call_later(CLOSED_WAIT, self._forget_names)
            if not self._view_checked and event["text"].strip():
                self._view_checked = True
                self.loop.call_later(VIEW_WAIT, self._start_in_volume)
        elif event["t"] == "lcd":
            self._remember_names(event.get("u", 0))
        elif event["t"] == "logic" and not event["on"]:
            self._release_mutes()
        elif self._held_mutes is not None and event["t"] == "led" and event["name"] == "mute":
            self._held_mutes[key] = event
            return
        if self._held is not None and event["t"] in DISPLAY_EVENTS:
            self._held[key] = event
            return
        # (In the Sends view those lights are the sends' own: see _faders_are_sends.)
        if event["t"] == "assign" or (event["t"] == "led" and event["name"] in ("mute", "solo")):
            self._look_at_mutes()
        for client in self.clients:
            client.pending[key] = event

    async def _flush_loop(self):
        # Each page has its own queue, so a slow page only delays itself.
        while True:
            await asyncio.sleep(FLUSH_INTERVAL)
            try:
                for client in list(self.clients):
                    if client.pending and not client.sending:
                        text = json.dumps(list(client.pending.values()), separators=(",", ":"))
                        client.pending = {}
                        client.sending = True
                        self.loop.create_task(self._send_pending(client, text))
            except Exception as exc:     # never let one bad update stop the updates
                self._warn("flush", "Problem sending updates: %r" % exc)

    async def _send_pending(self, client, text):
        try:
            await self._send(client, text)
        finally:
            client.sending = False

    async def _send(self, client, text):
        try:
            await client.ws.send_text(text)
            return True
        except (ConnectionClosed, asyncio.TimeoutError):
            self._drop(client)
            return False

    def _drop(self, client):
        client.ws.close()
        if client not in self.clients:
            return
        self.clients.discard(client)
        self._release(client)
        self.log("Device disconnected: %s (%d connected)" % (client.address, len(self.clients)))

    def _release(self, client):
        """Let go of anything the page was holding (fader touch, shift...) so Logic isn't stuck."""
        for unit, status, note in client.held:
            try:
                self.units[unit].port.send([[status, note, 0]])
            except Exception as exc:
                self._warn("release", "Could not release a held control: %r" % exc)
        client.held.clear()

    def disconnect_all(self):
        """Close every page; only devices that are still paired can come back."""
        for client in list(self.clients):
            self._drop(client)

    def _warn(self, key, message):
        """Log a problem, but the same kind of problem at most once a minute."""
        now = time.monotonic()
        if now - self._warned.get(key, -WARN_INTERVAL) < WARN_INTERVAL:
            return
        if len(self._warned) > 1000:
            self._warned.clear()
        self._warned[key] = now
        self.log(message)

    # ----- HTTP / WebSocket -----

    async def _handle(self, reader, writer):
        peer = writer.get_extra_info("peername")
        address = peer[0] if peer else "?"
        if self._connections >= MAX_CONNECTIONS:
            self._warn("busy", "Too many connections: refusing new ones for now.")
            writer.transport.abort()
            return
        # One device must not take every connection and keep the others out.
        opened = self._addresses.get(address, 0)
        if opened - sum(client.address == address for client in self.clients) >= MAX_PER_ADDRESS:
            self._warn("many-open:" + address, "Too many connections from %s: refusing more from it "
                       "for now." % address)
            writer.transport.abort()
            return
        self._addresses[address] = opened + 1
        self._connections += 1
        try:
            await self._handle_connection(reader, writer, address)
        except Exception as exc:
            # A bad request only ever ends its own connection.
            self._warn("error:" + address, "Ignored a bad request from %s: %r" % (address, exc))
        finally:
            self._connections -= 1
            self._addresses[address] -= 1
            if not self._addresses[address]:
                del self._addresses[address]
            try:
                writer.close()
            except Exception:
                pass

    async def _handle_connection(self, reader, writer, address):
        if not self.allow_any_address and not is_local_address(address):
            self._warn("addr:" + address, "Refused %s: it isn't on your local network "
                       "(start with --allow-any-address to allow it)." % address)
            writer.transport.abort()
            return
        try:
            request = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), REQUEST_TIMEOUT)
        except asyncio.LimitOverrunError:
            await self._respond(writer, "431 Request Header Fields Too Large", b"Too large")
            return
        except (asyncio.IncompleteReadError, asyncio.TimeoutError, ConnectionError, OSError,
                ValueError):
            return
        request = _parse_request(request)
        if request is None:
            await self._respond(writer, "400 Bad Request", b"Bad request")
            return
        method, path, query, headers = request

        if path == "/ws":
            await self._open_ws(reader, writer, address, query, headers)
        elif path == "/pair":
            await self._pair(reader, writer, address, method, headers)
        else:
            await self._serve_file(writer, method, path)

    async def _respond(self, writer, status, body, ctype="text/plain; charset=utf-8",
                       extra="", head_only=False):
        head = ("HTTP/1.1 %s\r\nContent-Type: %s\r\nContent-Length: %d\r\n"
                "Cache-Control: no-cache\r\nX-Content-Type-Options: nosniff\r\n"
                "X-Frame-Options: DENY\r\n%sConnection: close\r\n\r\n"
                % (status, ctype, len(body), extra))
        try:
            writer.write(head.encode("latin-1"))
            if not head_only:
                writer.write(body)
            await asyncio.wait_for(writer.drain(), REQUEST_TIMEOUT)
        except (ConnectionError, OSError, asyncio.TimeoutError):
            pass

    def _origin_ok(self, headers):
        """A browser page from another site must not drive the surface (or try codes)."""
        origin = headers.get("origin")
        if origin is None:
            return True                  # not a browser (no page involved)
        origin = origin.lower()
        host = headers.get("host", "").lower()
        for scheme in ("http://", "https://"):
            if origin.startswith(scheme):
                return bool(host) and origin[len(scheme):].rstrip("/") == host
        return False

    async def _open_ws(self, reader, writer, address, query, headers):
        key = headers.get("sec-websocket-key", "")
        if "websocket" not in headers.get("upgrade", "").lower() or not valid_key(key):
            await self._respond(writer, "400 Bad Request", b"Bad WebSocket request")
            return
        if not self._origin_ok(headers):
            self._warn("origin:" + address, "Refused a page from another site (%s) on %s."
                       % (headers.get("origin", "")[:100], address))
            await self._respond(writer, "403 Forbidden", b"Wrong origin")
            return
        if len(self.clients) >= MAX_CLIENTS:
            self._warn("clients", "Too many devices connected (%d)." % MAX_CLIENTS)
            await self._respond(writer, "503 Service Unavailable", b"Too many devices")
            return
        writer.write(handshake_response(key))
        ws = WebSocket(reader, writer)
        if self.pairing is not None:
            tokens = cookie_tokens(headers.get("cookie")) + query.get("token", [])[:2]
            if not self.pairing.token_ok(tokens):
                # Tell the page to ask for the pairing code, then hang up.
                try:
                    await ws.send_text('[{"t":"unpaired"}]')
                except ConnectionClosed:
                    pass
                ws.close(CLOSE_NOT_PAIRED, "not paired")
                return
        await self._serve_ws(ws, address)

    async def _pair(self, reader, writer, address, method, headers):
        if self.pairing is None:
            body = json.dumps({"ok": True, "open": True}).encode()
            await self._respond(writer, "200 OK", body, "application/json")
            return
        if method != "POST":
            await self._respond(writer, "405 Method Not Allowed", b"Use POST")
            return
        if not self._origin_ok(headers):
            await self._respond(writer, "403 Forbidden", b"Wrong origin")
            return
        length = headers.get("content-length", "")
        if ("transfer-encoding" in headers or not (length.isascii() and length.isdigit())
                or int(length) > MAX_BODY_BYTES):
            await self._respond(writer, "400 Bad Request", b"Bad request")
            return
        try:
            body = await asyncio.wait_for(reader.readexactly(int(length)), REQUEST_TIMEOUT)
        except (asyncio.IncompleteReadError, asyncio.TimeoutError, ConnectionError, OSError):
            return
        fields = urllib.parse.parse_qs(body.decode("utf-8", "replace"))
        code = (fields.get("code") or [""])[0]
        token, wait = self.pairing.try_code(address, code, headers.get("user-agent", ""))
        if token:
            cookie = ("Set-Cookie: %s=%s; Path=/; Max-Age=315360000; "
                      "Expires=Fri, 01 Jan 2100 00:00:00 GMT; HttpOnly; SameSite=Lax\r\n"
                      % (COOKIE, token))
            body = json.dumps({"ok": True, "token": token}).encode()
            await self._respond(writer, "200 OK", body, "application/json", extra=cookie)
        elif wait:
            body = json.dumps({"ok": False, "wait": wait}).encode()
            await self._respond(writer, "429 Too Many Requests", body, "application/json")
        else:
            body = json.dumps({"ok": False}).encode()
            await self._respond(writer, "403 Forbidden", body, "application/json")

    async def _serve_ws(self, ws, address):
        client = Client(ws, address)
        self.clients.add(client)
        self.log("Device connected: %s (%d connected)" % (address, len(self.clients)))
        hello = self.snapshot()
        try:
            await ws.send_text(json.dumps([hello], separators=(",", ":")))
            while client in self.clients:
                text = await asyncio.wait_for(ws.receive(), IDLE_TIMEOUT)
                replies = self._handle_page_message(client, text)
                if replies:
                    await self._send(client, json.dumps(replies, separators=(",", ":")))
                await asyncio.sleep(0)
        except asyncio.TimeoutError:
            pass                          # silent for too long: it reconnects if still there
        except ProtocolError as exc:
            self._warn("ws:" + address, "Closed %s: %s" % (address, exc))
        except ConnectionClosed:
            pass
        except Exception as exc:
            self._warn("ws:" + address, "Closed %s after an error: %r" % (address, exc))
        finally:
            self._drop(client)

    def _handle_page_message(self, client, text):
        """Handle one message from a page; returns events to send back to it."""
        if self.debug:
            self.log("page %s -> %s" % (client.address, text[:1000]))
        try:
            data = json.loads(text, parse_constant=_no_constants)
        except (ValueError, RecursionError):
            self._warn("json:" + client.address, "Ignored a message that isn't JSON from %s."
                       % client.address)
            return []
        events = data if isinstance(data, list) else [data]
        if len(events) > MAX_EVENTS_PER_MESSAGE:
            self._warn("many:" + client.address, "Ignored events past the first %d in a "
                       "message from %s." % (MAX_EVENTS_PER_MESSAGE, client.address))
            events = events[:MAX_EVENTS_PER_MESSAGE]
        replies = []
        for event in events:
            if not isinstance(event, dict):
                continue
            if not client.allow_event():
                self._warn("flood:" + client.address, "%s is sending too fast: dropping "
                           "messages." % client.address)
                break
            try:
                self._handle_event(client, event, replies)
            except Exception as exc:
                self._warn("event:" + client.address, "Ignored a bad message from %s: %r"
                           % (client.address, exc))
        return replies

    def _handle_event(self, client, event, replies):
        kind = event.get("t")
        if kind == "ping":
            ping_id = event.get("id")
            if not isinstance(ping_id, (int, str)) or isinstance(ping_id, bool):
                ping_id = None
            elif isinstance(ping_id, str):
                ping_id = ping_id[:40]
            replies.append({"t": "pong", "id": ping_id})
            return
        if kind == "log":
            # Errors reported by the page: old browsers have no console we can see.
            if client.allow_log():
                self.log("Page %s reports: %s" % (client.address, str(event.get("msg"))[:500]))
            return
        if self.paused:
            return
        if kind == "btn" and event.get("name") == "low_latency":
            if event.get("down") and self.menu:
                self.loop.create_task(self._toggle_low_latency())
            return
        if kind == "btn" and event.get("name") == "marker":
            # Not Mackie Control's Marker (it only changes what Rewind and Forward do):
            # Logic's Create Marker. Pages show the button only when it can be used.
            if event.get("down") and self.menu and self.menu_allowed:
                self.loop.create_task(self._create_marker())
            return
        if (kind == "btn" and event.get("name") == "write" and event.get("down")
                and self.menu_ok()):
            # The page asked first. Logic then warns about Write mode in an alert, and doesn't
            # answer the surface until its OK is pressed: press it. The press itself goes on.
            self.loop.create_task(self._close_write_alert())
        if kind == "btn" and event.get("name") in ("unmute_all", "solo_any"):
            if event.get("down"):
                self.loop.create_task(self._mute_solo(event["name"]))
            return
        if kind == "tempo":
            bpm = event.get("v")
            if (self.menu and isinstance(bpm, (int, float)) and not isinstance(bpm, bool)
                    and TEMPO_MIN <= bpm <= TEMPO_MAX):      # False for NaN too
                self.loop.create_task(self._change_tempo(round(float(bpm), 4), client))
            return
        if self._waiting is not None and kind in ("btn", "vpot"):
            if len(self._waiting) < MAX_EVENTS_PER_MESSAGE:
                self._waiting.append((client, event))
            return
        if self._inputs_wanted(event):
            self._waiting = [(client, event)]
            self.loop.create_task(self._read_inputs())
            return
        unit = event.get("u", 0)
        if not _is_int(unit) or not 0 <= unit < len(self.units):
            return
        knob = kind == "btn" and event.get("name") == "vpot"
        if kind in ("fader", "vpot") or (event.get("down") and (kind == "touch" or knob)):
            # In Logic's "All Sends" view ("DL") the strips' faders are the selected track's
            # sends. A finger still on a volume fader when another device opens it must not
            # move a send, nor the other way around. Its knobs are the sends' buses. (8 is the master: always itself.)
            if event.get("ch") != 8 and bool(event.get("sends")) != self._faders_are_sends():
                return
        if (kind == "btn" and event.get("down") and event.get("name") in ("mute", "solo")
                and self._faders_are_sends()):
            return      # there Logic uses them for the sends: mute, and before or after the fader
        messages = self.units[unit].surface.client_event(event)
        if self.debug:
            self.log("  -> Logic unit %d: %s" % (unit, " | ".join(
                " ".join("%02X" % b for b in m) for m in messages)))
        self._send_midi(unit, messages, client)

    async def _serve_file(self, writer, method, path):
        head_only = method == "HEAD"
        if method not in ("GET", "HEAD"):
            await self._respond(writer, "405 Method Not Allowed", b"Method not allowed")
            return
        path = urllib.parse.unquote(path, errors="replace")
        if path.endswith("/"):
            path += "index.html"
        if "\x00" in path or "\\" in path:
            await self._respond(writer, "404 Not Found", b"Not found", head_only=head_only)
            return
        full = os.path.realpath(os.path.join(self.web_dir, path.lstrip("/")))
        if not full.startswith(self.web_dir + os.sep):
            await self._respond(writer, "404 Not Found", b"Not found", head_only=head_only)
            return
        try:
            if not os.path.isfile(full) or os.path.getsize(full) > MAX_FILE_BYTES:
                raise FileNotFoundError(full)
            with open(full, "rb") as f:
                body = f.read()
        except OSError:
            if path == "/index.html":
                await self._respond(writer, "200 OK", PLACEHOLDER_PAGE,
                                    "text/html; charset=utf-8", head_only=head_only)
            else:
                await self._respond(writer, "404 Not Found", b"Not found", head_only=head_only)
            return
        if full == os.path.join(self.web_dir, "index.html"):
            body = self._mark_page(body)
        guessed = mimetypes.guess_type(full)[0] or "application/octet-stream"
        ctype = guessed + ("; charset=utf-8" if guessed.startswith("text/") or
                           guessed.endswith("javascript") else "")
        await self._respond(writer, "200 OK", body, ctype, head_only=head_only)


BETA_NAME = b"Legacy Remote Beta Features"
BETA_HOME_SCREEN_NAME = b"Legacy Beta"     # short enough not to be cut off under the icon


def _no_constants(name):
    raise ValueError("%s is not allowed" % name)


def _is_int(value):
    return isinstance(value, int) and not isinstance(value, bool)


def _parse_request(raw):
    """(method, path, query dict, headers) or None if it isn't a sane HTTP request."""
    lines = raw.decode("latin-1").split("\r\n")
    parts = lines[0].split(" ")
    if len(parts) != 3 or not parts[0].isalpha() or not parts[2].startswith("HTTP/1."):
        return None
    method, target = parts[0].upper(), parts[1]
    if not target.startswith("/"):
        return None
    headers = {}
    count = 0
    for line in lines[1:]:
        if not line:
            continue
        count += 1
        if count > MAX_HEADERS or ":" not in line:
            return None
        name, value = line.split(":", 1)
        headers[name.strip().lower()] = value.strip()
    path, _, query = target.split("#")[0].partition("?")
    try:
        query = urllib.parse.parse_qs(query, max_num_fields=20)
    except ValueError:
        return None
    return method, path, query, headers
