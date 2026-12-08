"""Serves the web surface and relays events between connected pages and Logic.

Everything runs on one asyncio loop: MIDI from CoreMIDI's thread is handed over
with call_soon_threadsafe, so the Mackie state is only touched from the loop.
"""

import asyncio
import json
import mimetypes
import os

from . import __version__
from .logic_menu import NoPermission
from .mackie import MackieSurface, MODEL_MAIN, MODEL_EXTENDER
from .websocket import WebSocket, ConnectionClosed, handshake_response

FLUSH_INTERVAL = 0.025   # seconds between batched updates to pages
SEND_TIMEOUT = 2.0       # drop pages that stop reading
MAX_HEADER_BYTES = 8192
LOW_LATENCY_POLL = 2.0   # seconds between checks of Logic's Low Latency mode
LOW_LATENCY_GRACE = 15.0 # seconds Logic gets to switch the mode after a tap
LOW_LATENCY_HELP = ("Low Latency button: macOS doesn't let the bridge use Logic's menus. In System "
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
    if kind in ("fader", "vpot", "meter"):
        return "%s:%s:%s" % (kind, unit, event["ch"])
    if kind == "led":
        return "led:%s:%s:%s" % (unit, event["name"], event["ch"])
    if kind == "lcd":
        return "lcd:%s" % unit
    return kind


class Client(object):
    def __init__(self, ws, address):
        self.ws = ws
        self.address = address
        self.held = set()   # (unit, status, note) to release if the page disconnects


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

    logic_menu (optional) reads and toggles Logic's Low Latency Monitoring Mode,
    which Mackie Control has no button for; see logic_menu.LogicMenu.
    """

    def __init__(self, web_dir, midi_factory, log=print, debug=False, extenders=0,
                 logic_menu=None):
        self.web_dir = os.path.abspath(web_dir)
        self.log = log
        self.debug = debug
        self.units = [Unit(i, self._queue) for i in range(1 + extenders)]
        self.clients = set()
        self._pending = {}
        self._midi_factory = midi_factory
        self.loop = None
        self._flusher = None
        self.menu = logic_menu
        self.low_latency = None      # True / False, None while unknown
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
            self._watcher = self.loop.create_task(self._watch_low_latency())
        return await asyncio.start_server(self._handle, host, port)

    def close(self):
        if self._flusher:
            self._flusher.cancel()
        if self._watcher:
            self._watcher.cancel()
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
        replies = u.surface.from_logic(msg)
        if replies:
            u.port.send(replies)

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
        return {"t": "state", "logic": main["logic"], "tc": main["tc"], "assign": main["assign"],
                "units": units, "version": __version__}

    # ----- Low Latency Monitoring Mode (through Logic's menus) -----

    async def _menu_call(self, fn):
        """Run a blocking LogicMenu call in a thread; None if it can't tell."""
        try:
            state = await self.loop.run_in_executor(None, fn)
        except NoPermission:
            if not self._menu_warned:
                self._menu_warned = True
                self.log(LOW_LATENCY_HELP)
            return None
        self._menu_warned = False
        return state

    def _set_low_latency(self, state):
        if state is None or state == self.low_latency:
            return
        self.low_latency = state
        self._queue({"t": "led", "u": 0, "name": "low_latency", "ch": None, "v": 1 if state else 0})

    async def _toggle_low_latency(self):
        if self._menu_busy:
            return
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

    async def _watch_low_latency(self):
        """Follow changes made in Logic itself, while a page is connected."""
        while True:
            await asyncio.sleep(LOW_LATENCY_POLL)
            if self.clients and not self._menu_busy and not self._menu_warned:
                await self._check_low_latency()

    # ----- updates to pages -----

    def _queue(self, event):
        self._pending[_event_key(event)] = event

    async def _flush_loop(self):
        while True:
            await asyncio.sleep(FLUSH_INTERVAL)
            if not self._pending or not self.clients:
                self._pending.clear()
                continue
            text = json.dumps(list(self._pending.values()), separators=(",", ":"))
            self._pending.clear()
            await asyncio.gather(*[self._send(c, text) for c in list(self.clients)])

    async def _send(self, client, text):
        try:
            await asyncio.wait_for(client.ws.send_text(text), SEND_TIMEOUT)
        except (ConnectionClosed, asyncio.TimeoutError):
            await self._drop(client)

    async def _drop(self, client):
        if client not in self.clients:
            return
        self.clients.discard(client)
        # Release anything the page was holding (fader touch, shift...) so Logic isn't stuck.
        for unit, status, note in client.held:
            self.units[unit].port.send([[status, note, 0]])
        client.held.clear()
        await client.ws.close()
        self.log("Device disconnected: %s (%d connected)" % (client.address, len(self.clients)))

    # ----- HTTP / WebSocket -----

    async def _handle(self, reader, writer):
        address = (writer.get_extra_info("peername") or ("?",))[0]
        try:
            request = await reader.readuntil(b"\r\n\r\n")
        except (asyncio.IncompleteReadError, asyncio.LimitOverrunError, ConnectionError):
            writer.close()
            return
        if len(request) > MAX_HEADER_BYTES:
            writer.close()
            return
        lines = request.decode("latin-1").split("\r\n")
        parts = lines[0].split(" ")
        if len(parts) < 2:
            writer.close()
            return
        method, path = parts[0], parts[1]
        headers = {}
        for line in lines[1:]:
            if ":" in line:
                name, value = line.split(":", 1)
                headers[name.strip().lower()] = value.strip()

        if path.split("?")[0] == "/ws" and "websocket" in headers.get("upgrade", "").lower():
            key = headers.get("sec-websocket-key")
            if not key:
                writer.close()
                return
            writer.write(handshake_response(key))
            await self._serve_ws(WebSocket(reader, writer), address)
        else:
            await self._serve_file(writer, method, path)

    async def _serve_ws(self, ws, address):
        client = Client(ws, address)
        self.clients.add(client)
        self.log("Device connected: %s (%d connected)" % (address, len(self.clients)))
        hello = self.snapshot()
        try:
            await ws.send_text(json.dumps([hello], separators=(",", ":")))
            while True:
                text = await ws.receive()
                self._handle_page_message(client, text)
                await asyncio.sleep(0)
        except ConnectionClosed:
            pass
        finally:
            await self._drop(client)

    def _handle_page_message(self, client, text):
        if self.debug:
            self.log("page %s -> %s" % (client.address, text))
        try:
            data = json.loads(text)
        except ValueError:
            return
        events = data if isinstance(data, list) else [data]
        for event in events:
            if not isinstance(event, dict):
                continue
            if event.get("t") == "ping":
                pong = json.dumps([{"t": "pong", "id": event.get("id")}])
                self.loop.create_task(self._send(client, pong))
                continue
            if event.get("t") == "log":
                # Errors reported by the page: old browsers have no console we can see.
                self.log("Page %s reports: %s" % (client.address, str(event.get("msg"))[:500]))
                continue
            if event.get("t") == "btn" and event.get("name") == "low_latency":
                if event.get("down") and self.menu:
                    self.loop.create_task(self._toggle_low_latency())
                continue
            unit = event.get("u", 0)
            if not isinstance(unit, int) or not 0 <= unit < len(self.units):
                continue
            messages = self.units[unit].surface.client_event(event)
            if self.debug:
                self.log("  -> Logic unit %d: %s" % (unit, " | ".join(
                    " ".join("%02X" % b for b in m) for m in messages)))
            self._send_midi(unit, messages, client)

    async def _serve_file(self, writer, method, path):
        path = path.split("?")[0].split("#")[0]
        if path.endswith("/"):
            path += "index.html"
        full = os.path.abspath(os.path.join(self.web_dir, path.lstrip("/")))
        body = None
        ctype = "text/html; charset=utf-8"
        status = "200 OK"
        if method not in ("GET", "HEAD"):
            status, body = "405 Method Not Allowed", b"Method not allowed"
            ctype = "text/plain"
        elif not (full == self.web_dir or full.startswith(self.web_dir + os.sep)):
            status, body, ctype = "404 Not Found", b"Not found", "text/plain"
        elif os.path.isfile(full):
            with open(full, "rb") as f:
                body = f.read()
            guessed = mimetypes.guess_type(full)[0] or "application/octet-stream"
            ctype = guessed + ("; charset=utf-8" if guessed.startswith("text/") or
                               guessed.endswith("javascript") else "")
        elif path == "/index.html":
            body = PLACEHOLDER_PAGE
        else:
            status, body, ctype = "404 Not Found", b"Not found", "text/plain"
        head = ("HTTP/1.1 %s\r\nContent-Type: %s\r\nContent-Length: %d\r\n"
                "Cache-Control: no-cache\r\nConnection: close\r\n\r\n" % (status, ctype, len(body)))
        try:
            writer.write(head.encode("ascii"))
            if method != "HEAD":
                writer.write(body)
            await writer.drain()
        except ConnectionError:
            pass
        writer.close()
