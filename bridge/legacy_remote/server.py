"""Serves the web surface and relays events between connected pages and Logic.

Everything runs on one asyncio loop: MIDI from CoreMIDI's thread is handed over
with call_soon_threadsafe, so the Mackie state is only touched from the loop.
"""

import asyncio
import json
import mimetypes
import os

from . import __version__
from .mackie import MackieSurface, MODEL_MAIN, MODEL_EXTENDER
from .websocket import WebSocket, ConnectionClosed, handshake_response

FLUSH_INTERVAL = 0.025   # seconds between batched updates to pages
SEND_TIMEOUT = 2.0       # drop pages that stop reading
MAX_HEADER_BYTES = 8192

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
    """midi_factory(unit_index, on_message) returns a port with send() and close()."""

    def __init__(self, web_dir, midi_factory, log=print, debug=False, extenders=0):
        self.web_dir = os.path.abspath(web_dir)
        self.log = log
        self.debug = debug
        self.units = [Unit(i, self._queue) for i in range(1 + extenders)]
        self.clients = set()
        self._pending = {}
        self._midi_factory = midi_factory
        self.loop = None
        self._flusher = None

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
        return await asyncio.start_server(self._handle, host, port)

    def close(self):
        if self._flusher:
            self._flusher.cancel()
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
            units.append({"faders": snap["faders"], "leds": snap["leds"], "lcd": snap["lcd"],
                          "vpots": snap["vpots"], "meters": snap["meters"]})
        return {"t": "state", "logic": main["logic"], "tc": main["tc"], "assign": main["assign"],
                "units": units, "version": __version__}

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
