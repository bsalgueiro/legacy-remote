"""Record a short promo clip of the page, with the touches shown.

    python3 tools/make_promo.py

Runs the simulated Logic session from demo_logic.py (on port 8798), made to
answer taps the way Logic would: buttons light up, Stop and Play stop and start
the clock. Headless Chrome shows the page inside an iPad frame; a script drags
faders, taps buttons and swipes the strips while a circle shows each touch.
Frames are captured in real time and ffmpeg turns them into
dist/promo/legacy-remote.mp4 and dist/promo/legacy-remote.gif.
"""

import asyncio
import base64
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, "bridge"))

import demo_logic  # noqa: E402
from screenshots import CHROME, DevTools  # noqa: E402
from legacy_remote.server import Bridge  # noqa: E402

PORT = 8798
DEBUG_PORT = 9334
OUT = os.path.join(ROOT, "dist", "promo")
CANVAS_W, CANVAS_H = 1200, 880          # page around the iPad
SCREEN_W, SCREEN_H = 1024, 768          # the iPad's screen
SCALE = 1.5                             # device pixels per CSS pixel in the capture

STATE = {"playing": True}


class LogicLikePort(object):
    """Stands in for Logic: answers button presses like Logic does."""

    LIT = {}   # (unit, note) -> on

    def __init__(self, index, on_message):
        self.index = index
        self.on_message = on_message

    def send(self, messages):
        for msg in messages:
            if len(msg) != 3 or msg[0] != 0x90 or msg[2] == 0:
                continue                       # only button presses matter here
            note = msg[1]
            if note < 0x20:                    # rec, solo, mute, select on a strip
                key = (self.index, note)
                on = not self.LIT.get(key, False)
                self.LIT[key] = on
                self.on_message([0x90, note, 0x7F if on else 0])
            elif self.index == 0 and note in (0x5D, 0x5E):   # stop, play
                STATE["playing"] = note == 0x5E
                self.on_message([0x90, 0x5E, 0x7F if STATE["playing"] else 0])

    def close(self):
        pass


WRAPPER = """<!DOCTYPE html><html><head><meta charset="utf-8"><style>
html, body { margin: 0; width: %(cw)dpx; height: %(ch)dpx; overflow: hidden; background: #101114; }
.glow { position: absolute; border-radius: 50%%; filter: blur(70px); }
.tablet { position: absolute; left: %(tx)dpx; top: %(ty)dpx; padding: 20px; border-radius: 40px;
          background: #23262b; border: 1px solid #3a3e44; box-shadow: 0 40px 90px rgba(0,0,0,.6); }
iframe { display: block; width: %(sw)dpx; height: %(sh)dpx; border: 0; border-radius: 10px; background: #000; }
#touch { position: absolute; width: 56px; height: 56px; margin: -28px 0 0 -28px; border-radius: 50%%;
         background: rgba(255,255,255,.28); border: 2px solid rgba(255,255,255,.85);
         box-shadow: 0 0 18px rgba(143,211,255,.7); pointer-events: none; opacity: 0;
         transition: opacity .12s, transform .12s; transform: scale(.6); z-index: 9; }
#touch.down { opacity: 1; transform: scale(1); }
</style></head><body>
<div class="glow" style="left:-160px;top:420px;width:620px;height:520px;background:rgba(255,154,46,.14)"></div>
<div class="glow" style="left:720px;top:-180px;width:680px;height:560px;background:rgba(103,193,255,.14)"></div>
<div class="tablet"><iframe src="/"></iframe></div>
<div id="touch"></div>
</body></html>"""


def lerp(a, b, f):
    return a + (b - a) * f


def ease(f):
    return f * f * (3 - 2 * f)


class Director(object):
    """Moves the finger along a timeline and records frames."""

    def __init__(self, tools, frames_dir):
        self.tools = tools
        self.frames_dir = frames_dir
        self.frames = []       # (path, timestamp)
        self.start = time.time()
        self.down = False
        self.x = self.y = 0

    # ----- page helpers -----
    def rect(self, js):
        """Rect of an element inside the app, in wrapper coordinates."""
        r = self.tools.call("Runtime.evaluate", returnByValue=True, expression=(
            "(function(document){return %s;})(document.querySelector('iframe').contentDocument)" % js
        ))["result"]["value"]
        return {"x": r["x"] + self.offset[0], "y": r["y"] + self.offset[1], "w": r["w"], "h": r["h"]}

    def strip_part(self, name, selector):
        return self.rect(
            "(function(){var s=[].filter.call(document.querySelectorAll('.rail .strip'),"
            "function(e){return e.querySelector('.name').textContent==%s;})[0];"
            "var r=s.querySelector(%s).getBoundingClientRect();"
            "return {x:r.left,y:r.top,w:r.width,h:r.height};})()" % (json.dumps(name), json.dumps(selector)))

    def element(self, selector):
        return self.rect("(function(){var r=document.querySelector(%s).getBoundingClientRect();"
                         "return {x:r.left,y:r.top,w:r.width,h:r.height};})()" % json.dumps(selector))

    # ----- finger -----
    def _mouse(self, kind):
        self.tools.call("Input.dispatchMouseEvent", type=kind, x=self.x, y=self.y, button="left",
                        buttons=1 if self.down else 0, clickCount=1)
        self.tools.call("Runtime.evaluate", expression=(
            "var t=document.getElementById('touch');t.style.left='%dpx';t.style.top='%dpx';"
            "t.className=%s;" % (self.x, self.y, "'down'" if self.down else "''")))

    def frame(self):
        shot = self.tools.call("Page.captureScreenshot", format="jpeg", quality=92)
        path = os.path.join(self.frames_dir, "f%05d.jpg" % len(self.frames))
        with open(path, "wb") as f:
            f.write(base64.b64decode(shot["data"]))
        self.frames.append((path, time.time()))

    def wait(self, seconds):
        end = time.time() + seconds
        while time.time() < end:
            self.frame()

    def press(self, x, y):
        self.x, self.y, self.down = x, y, True
        self._mouse("mousePressed")
        self.wait(0.12)

    def release(self):
        self.down = False
        self._mouse("mouseReleased")

    def drag(self, x, y, seconds):
        x0, y0, start = self.x, self.y, time.time()
        while True:
            f = min(1.0, (time.time() - start) / seconds)
            self.x, self.y = lerp(x0, x, ease(f)), lerp(y0, y, ease(f))
            self._mouse("mouseMoved")
            self.frame()
            if f >= 1.0:
                break

    def tap(self, r, hold=0.18):
        self.press(r["x"] + r["w"] / 2, r["y"] + r["h"] / 2)
        self.wait(hold)
        self.release()

    def fader(self, name, dy, back=None):
        cap = self.strip_part(name, ".cap")
        self.press(cap["x"] + cap["w"] / 2, cap["y"] + cap["h"] / 2)
        self.drag(self.x, self.y + dy, 1.0)
        if back is not None:
            self.drag(self.x, self.y + back, 0.7)
        self.wait(0.15)
        self.release()

    # ----- the clip -----
    def run(self):
        self.wait(1.2)
        self.fader("Lead Vx", -70, back=25)              # bring the vocal up
        self.wait(0.5)
        self.tap(self.strip_part("Bass", ".btn.b-mute"))  # mute the bass
        self.wait(0.5)
        self.tap(self.strip_part("Kick", ".btn.b-solo"))  # solo the kick
        self.wait(0.6)
        self.tap(self.strip_part("Kick", ".btn.b-solo"))  # and back
        self.wait(0.5)
        zone = self.element(".pan-zone")                  # swipe to the next tracks
        y = zone["y"] + zone["h"] * 0.4
        self.press(zone["x"] + zone["w"] * 0.8, y)
        self.drag(zone["x"] + zone["w"] * 0.2, y, 0.9)
        self.release()
        self.wait(1.0)
        self.fader("Strings", 60)
        self.wait(0.4)
        self.press(zone["x"] + zone["w"] * 0.2, y)        # and back
        self.drag(zone["x"] + zone["w"] * 0.85, y, 0.9)
        self.release()
        self.wait(0.8)
        self.tap(self.element(".btn.b-stop"))
        self.wait(1.0)
        self.tap(self.element(".btn.b-play"))
        self.wait(1.2)


async def serve(web_dir):
    bridge = Bridge(web_dir, LogicLikePort, log=lambda *a: None,
                    extenders=demo_logic.EXTENDERS)
    await bridge.start("127.0.0.1", PORT)
    demo_logic.setup(bridge)
    # what setup() lit, so a tap turns it off again
    LogicLikePort.LIT.update({(0, 0x00 + 6): True, (0, 0x18 + 6): True,
                              (0, 0x08 + 1): True, (1, 0x10 + 3): True})
    t, last = 0.0, time.time()
    while True:
        now = time.time()
        if STATE["playing"]:
            t += now - last
            demo_logic.meters(bridge, t)
        demo_logic.timecode(bridge, t)
        last = now
        await asyncio.sleep(0.05)


TX, TY = (CANVAS_W - SCREEN_W - 42) // 2, (CANVAS_H - SCREEN_H - 42) // 2


def make_web_dir():
    """A copy of web/ with the iPad-frame page added, served by the bridge."""
    web_dir = os.path.join(tempfile.mkdtemp(), "web")
    shutil.copytree(os.path.join(ROOT, "web"), web_dir)
    with open(os.path.join(web_dir, "promo.html"), "w") as f:
        f.write(WRAPPER % {"cw": CANVAS_W, "ch": CANVAS_H, "sw": SCREEN_W, "sh": SCREEN_H,
                           "tx": TX, "ty": TY})
    return web_dir


def record():
    profile = tempfile.mkdtemp()
    frames_dir = tempfile.mkdtemp()
    tx, ty = TX, TY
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
        tools = DevTools([p for p in pages if p.get("type") == "page"][0]["webSocketDebuggerUrl"])
        tools.call("Emulation.setDeviceMetricsOverride", width=CANVAS_W, height=CANVAS_H,
                   deviceScaleFactor=SCALE, mobile=False)
        tools.call("Page.enable")
        tools.call("Page.navigate", url="http://127.0.0.1:%d/promo.html" % PORT)
        time.sleep(6)   # page connected, past the first latency reading
        director = Director(tools, frames_dir)
        director.offset = (tx + 21, ty + 21)   # border + padding of the frame
        director.run()
        return director.frames, frames_dir
    finally:
        chrome.terminate()
        shutil.rmtree(profile, ignore_errors=True)


def encode(frames, frames_dir):
    os.makedirs(OUT, exist_ok=True)
    listing = os.path.join(frames_dir, "frames.txt")
    with open(listing, "w") as f:
        for i, (path, stamp) in enumerate(frames):
            nxt = frames[i + 1][1] if i + 1 < len(frames) else stamp + 0.1
            f.write("file '%s'\nduration %.4f\n" % (path, nxt - stamp))
        f.write("file '%s'\n" % frames[-1][0])
    mp4 = os.path.join(OUT, "legacy-remote.mp4")
    gif = os.path.join(OUT, "legacy-remote.gif")
    subprocess.check_call(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0",
                           "-i", listing, "-vf", "fps=30,scale=1440:-2:flags=lanczos",
                           "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20",
                           "-movflags", "+faststart", mp4])
    subprocess.check_call(["ffmpeg", "-y", "-loglevel", "error", "-i", mp4, "-vf",
                           "fps=15,scale=720:-1:flags=lanczos,split[a][b];"
                           "[a]palettegen=max_colors=160[p];[b][p]paletteuse=dither=bayer:bayer_scale=4",
                           gif])
    for path in (mp4, gif):
        print("wrote %s (%.1f MB)" % (os.path.relpath(path, ROOT), os.path.getsize(path) / 1e6))


def main():
    loop = asyncio.new_event_loop()
    web_dir = make_web_dir()
    server = loop.create_task(serve(web_dir))

    async def go():
        await asyncio.sleep(0.5)
        return await asyncio.to_thread(record)

    frames, frames_dir = loop.run_until_complete(go())
    server.cancel()
    print("%d frames over %.1f s" % (len(frames), frames[-1][1] - frames[0][1]))
    encode(frames, frames_dir)
    shutil.rmtree(frames_dir, ignore_errors=True)
    shutil.rmtree(os.path.dirname(web_dir), ignore_errors=True)


if __name__ == "__main__":
    main()
