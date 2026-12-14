"""Take the screenshots used in the docs, with headless Google Chrome.

Start the demo first (python3 tools/demo_logic.py), then:

    python3 tools/screenshots.py                    # every Grey picture
    python3 tools/screenshots.py ipad-portrait      # only the pictures named

Each picture has a theme. The demo sets the theme for every page, so run it
with the theme of the pictures you want (python3 tools/demo_logic.py --theme
dark for the Dark ones) and pass the same --theme here; pictures in the other
theme are skipped.

Writes PNGs to docs/images/. Uses only the Python standard library: Chrome is
driven through its DevTools protocol, in real time, so the meters are live.
The shots of the Sends and Plug-ins views tap the page's buttons first, as a
finger would.
"""

import argparse
import base64
import json
import os
import socket
import struct
import subprocess
import tempfile
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "docs", "images")
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
URL = "http://localhost:8799"
DEBUG_PORT = 9333

# Taps for the page, run before a shot. tap(element) presses and lets go;
# button(label) is a bottom-bar button; tile(n) the n-th visible plug-in tile;
# key(label) a key of the tempo keypad.
HELPERS = """
function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function tap(el) {
  var r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
  el.dispatchEvent(new MouseEvent('mousedown', {bubbles: true, clientX: x, clientY: y, button: 0}));
  return wait(120).then(function () {
    document.dispatchEvent(new MouseEvent('mouseup', {bubbles: true, clientX: x, clientY: y, button: 0}));
  });
}
function button(label) {
  return [].filter.call(document.querySelectorAll('#bottom .btn'), function (b) {
    return b.textContent === label; })[0];
}
function key(label) {
  return [].filter.call(document.querySelectorAll('.tempo-panel .btn'), function (b) {
    return b.textContent === label; })[0];
}
function tile(n) {
  return [].filter.call(document.querySelectorAll('.plugin-tile'), function (t) {
    return t.offsetParent; })[n];
}
"""

SENDS = "tap(button('Sends')).then(function () { return wait(3500); })"
PLUGINS = "tap(button('Plug-ins')).then(function () { return wait(4500); })"
SETTINGS = PLUGINS + ".then(function () { return tap(tile(1)); }).then(function () { return wait(2000); })"
EQ = PLUGINS + ".then(function () { return tap(tile(0)); }).then(function () { return wait(5000); })"
TEMPO = ("tap(document.getElementById('tempo')).then(function () { return wait(300); })"
         ".then(function () { return tap(key('1')); }).then(function () { return tap(key('2')); })"
         ".then(function () { return tap(key('8')); }).then(function () { return wait(300); })")
# The n-th plug-in in the demo's Lead V list (0 Channel EQ, 1 Compressor, 2 Noise Gate,
# 3 DeEsser 2, 4 Gain, 5 Adaptive Limiter), opened
def plugin(n, wait=3000):
    return PLUGINS + (".then(function () { return tap(tile(%d)); })"
                      ".then(function () { return wait(%d); })" % (n, wait))


VOLUME = "tap(button('Volume')).then(function () { return wait(2500); })"

# name, width, height, mobile, taps before the shot (None: the page as it opens), theme
SHOTS = [
    ("ipad-landscape", 1024, 768, True, None, "grey"),
    ("ipad-portrait", 768, 1024, True, TEMPO, "dark"),
    ("phone-portrait", 390, 844, True, None, "grey"),
    ("phone-landscape", 844, 390, True, None, "grey"),
    ("ipad-sends", 1024, 768, True, SENDS, "grey"),
    ("ipad-plugins", 1024, 768, True, PLUGINS, "grey"),
    ("ipad-plugin-settings", 1024, 768, True, SETTINGS, "grey"),
    ("ipad-eq", 1024, 768, True, EQ, "grey"),
    ("ipad-tempo", 1024, 768, True, TEMPO, "grey"),
    # The website's Graphic Plug-in Interface: just the plug-in's panel (see CROP)
    ("plugin-eq", 1024, 768, True, plugin(0, 5000), "grey"),
    ("plugin-comp", 1024, 768, True, plugin(1), "grey"),
    ("plugin-gate", 1024, 768, True, plugin(2), "grey"),
    ("plugin-deess", 1024, 768, True, plugin(3), "grey"),
    ("plugin-gain", 1024, 768, True, plugin(4), "grey"),
    ("plugin-limit", 1024, 768, True, plugin(5), "grey"),
]
# Pictures cut down to one element of the page (a CSS selector: the first one on screen)
CROP = {name: ".plugins" for name in ("plugin-eq", "plugin-comp", "plugin-gate", "plugin-deess",
                                      "plugin-gain", "plugin-limit")}


class DevTools(object):
    """Just enough of a WebSocket client to talk to Chrome's DevTools."""

    def __init__(self, ws_url):
        host_port, path = ws_url[len("ws://"):].split("/", 1)
        host, port = host_port.split(":")
        self.sock = socket.create_connection((host, int(port)))
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall(("GET /%s HTTP/1.1\r\nHost: %s\r\nUpgrade: websocket\r\n"
                           "Connection: Upgrade\r\nSec-WebSocket-Key: %s\r\n"
                           "Sec-WebSocket-Version: 13\r\n\r\n" % (path, host_port, key)).encode())
        response = b""
        while b"\r\n\r\n" not in response:
            response += self.sock.recv(1)
        self.next_id = 0

    def _recv_exact(self, n):
        data = b""
        while len(data) < n:
            chunk = self.sock.recv(n - len(data))
            if not chunk:
                raise IOError("DevTools connection closed")
            data += chunk
        return data

    def _recv_message(self):
        first, second = self._recv_exact(2)
        length = second & 0x7F
        if length == 126:
            length = struct.unpack(">H", self._recv_exact(2))[0]
        elif length == 127:
            length = struct.unpack(">Q", self._recv_exact(8))[0]
        return self._recv_exact(length).decode()

    def call(self, method, **params):
        self.next_id += 1
        payload = json.dumps({"id": self.next_id, "method": method, "params": params}).encode()
        mask = os.urandom(4)
        header = bytes([0x81])
        if len(payload) < 126:
            header += bytes([0x80 | len(payload)])
        else:
            header += bytes([0x80 | 126]) + struct.pack(">H", len(payload))
        self.sock.sendall(header + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))
        while True:
            message = json.loads(self._recv_message())
            if message.get("id") == self.next_id:
                if "error" in message:
                    raise RuntimeError(message["error"])
                return message.get("result", {})


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("names", nargs="*", help="pictures to take (default: all in the theme)")
    parser.add_argument("--theme", default="grey", help="the theme the demo runs with: grey or dark")
    args = parser.parse_args()
    known = [s[0] for s in SHOTS]
    unknown = [n for n in args.names if n not in known]
    if unknown:
        parser.error("unknown picture: %s (known: %s)" % (", ".join(unknown), ", ".join(known)))
    shots = [s for s in SHOTS if (not args.names or s[0] in args.names) and s[5] == args.theme]
    skipped = [s[0] for s in SHOTS if s[0] in args.names and s[5] != args.theme]
    if skipped:
        print("skipped (other theme): %s" % ", ".join(skipped))
    if not shots:
        return
    os.makedirs(OUT, exist_ok=True)
    profile = tempfile.mkdtemp()
    chrome = subprocess.Popen([CHROME, "--headless=new", "--hide-scrollbars",
                               "--remote-debugging-port=%d" % DEBUG_PORT,
                               "--user-data-dir=" + profile, "about:blank"],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(50):
            try:
                pages = json.load(urllib.request.urlopen("http://127.0.0.1:%d/json" % DEBUG_PORT))
                break
            except OSError:
                time.sleep(0.2)
        page = [p for p in pages if p.get("type") == "page"][0]
        tools = DevTools(page["webSocketDebuggerUrl"])
        for name, width, height, mobile, taps, theme in shots:
            tools.call("Emulation.setDeviceMetricsOverride", width=width, height=height,
                       deviceScaleFactor=2, mobile=mobile)
            tools.call("Page.navigate", url=URL)
            time.sleep(6)  # past the first latency reading (pings every 5 s)
            if taps:
                tools.call("Runtime.evaluate", expression=HELPERS + taps, awaitPromise=True)
            options = {}
            if name in CROP:
                # the first one on screen (the Sends view uses the same class)
                box = tools.call("Runtime.evaluate", returnByValue=True, expression=(
                    "[].map.call(document.querySelectorAll(%s), function (e) {"
                    " var r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })"
                    ".filter(function (r) { return r[2] > 0 && r[3] > 0; })[0]" % json.dumps(CROP[name])))
                x, y, w, h = box["result"]["value"]
                options["clip"] = {"x": x, "y": y, "width": w, "height": h, "scale": 1}
            shot = tools.call("Page.captureScreenshot", format="png", **options)
            if taps:
                # Back to the Volume view, so the next shot opens as usual.
                tools.call("Runtime.evaluate", expression=HELPERS + VOLUME, awaitPromise=True)
            path = os.path.join(OUT, name + ".png")
            with open(path, "wb") as f:
                f.write(base64.b64decode(shot["data"]))
            print("wrote", os.path.relpath(path, ROOT))
    finally:
        chrome.terminate()


if __name__ == "__main__":
    main()
