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
from .logic_menu import NoPermission
from .mackie import MackieSurface, MODEL_MAIN, MODEL_EXTENDER
from .pairing import COOKIE, cookie_tokens, is_local_address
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
MAX_CLIENTS = 32         # connected pages at once
MAX_EVENTS_PER_MESSAGE = 100
EVENT_RATE = 1000.0      # events a second a page may send on average...
EVENT_BURST = 2000.0     # ...and in a burst
LOG_RATE = 0.5           # page error reports a second, after a burst of
LOG_BURST = 20.0
WARN_INTERVAL = 60.0     # the same problem is logged at most once a minute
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

    logic_menu (optional) reads and toggles Logic's Low Latency Monitoring Mode,
    which Mackie Control has no button for; see logic_menu.LogicMenu.

    pairing (optional, a pairing.Pairing): only paired devices may open the surface.
    Without it, any device that can reach the bridge may. Unless allow_any_address
    is set, only loopback and local network addresses can connect at all.
    """

    def __init__(self, web_dir, midi_factory, log=print, debug=False, extenders=0,
                 logic_menu=None, pairing=None, allow_any_address=False):
        self.web_dir = os.path.realpath(web_dir)
        self.pairing = pairing
        self.allow_any_address = allow_any_address
        self._warned = {}
        self._connections = 0
        self.log = log
        self.debug = debug
        self.units = [Unit(i, self._queue) for i in range(1 + extenders)]
        self.clients = set()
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
        return await asyncio.start_server(self._handle, host, port, limit=MAX_HEADER_BYTES)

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
        if self.debug and event["t"] not in ("meter", "tc"):
            # Meters and the clock change many times a second: leave them out.
            self.log("Logic -> pages: %s" % json.dumps(event, separators=(",", ":")))
        key = _event_key(event)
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
        # Release anything the page was holding (fader touch, shift...) so Logic isn't stuck.
        for unit, status, note in client.held:
            try:
                self.units[unit].port.send([[status, note, 0]])
            except Exception as exc:
                self._warn("release", "Could not release a held control: %r" % exc)
        client.held.clear()
        self.log("Device disconnected: %s (%d connected)" % (client.address, len(self.clients)))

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
        self._connections += 1
        try:
            await self._handle_connection(reader, writer, address)
        except Exception as exc:
            # A bad request only ever ends its own connection.
            self._warn("error:" + address, "Ignored a bad request from %s: %r" % (address, exc))
        finally:
            self._connections -= 1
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
        if kind == "btn" and event.get("name") == "low_latency":
            if event.get("down") and self.menu:
                self.loop.create_task(self._toggle_low_latency())
            return
        unit = event.get("u", 0)
        if not _is_int(unit) or not 0 <= unit < len(self.units):
            return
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
        guessed = mimetypes.guess_type(full)[0] or "application/octet-stream"
        ctype = guessed + ("; charset=utf-8" if guessed.startswith("text/") or
                           guessed.endswith("javascript") else "")
        await self._respond(writer, "200 OK", body, ctype, head_only=head_only)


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
