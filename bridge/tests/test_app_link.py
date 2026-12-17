import asyncio
import json
import os
import queue
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request

from legacy_remote.server import Bridge

BRIDGE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class AppModeTest(unittest.TestCase):
    """Runs the bridge as the Mac app does, with a home folder of its own."""

    def start(self, port, *options):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        process = subprocess.Popen(
            [sys.executable, "-m", "legacy_remote", "--app", "--no-midi", "--host", "127.0.0.1",
             "--port", str(port)] + list(options), cwd=BRIDGE, env=dict(os.environ, HOME=home.name),
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        self.addCleanup(process.stdout.close)
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        events = queue.Queue()

        def read():
            try:
                for line in process.stdout:
                    events.put(json.loads(line))
            except ValueError:
                pass                         # closed at the end of the test

        threading.Thread(target=read, daemon=True).start()
        return process, events

    def test_status_then_stops_with_the_app(self):
        port = free_port()
        process, events = self.start(port)
        status = events.get(timeout=10)
        self.assertEqual(status["event"], "status")
        self.assertEqual((status["paired"], status["connected"], status["strips"]), (0, 0, 64))
        self.assertTrue(status["code"])
        for address in status["addresses"]:
            self.assertTrue(address.endswith(":%d" % port))
        process.stdin.write("not json\n[]\n")
        self.command(process, "new_code")
        self.assertEqual(events.get(timeout=5)["event"], "log")
        self.assertNotEqual(events.get(timeout=5)["code"], status["code"])
        process.stdin.close()                # the app quit or crashed
        self.assertEqual(process.wait(timeout=5), 0)

    def command(self, process, cmd):
        process.stdin.write(json.dumps({"cmd": cmd}) + "\n")
        process.stdin.flush()

    def test_the_app_changes_the_colors(self):
        port = free_port()
        process, events = self.start(port)
        events.get(timeout=10)
        url = "http://127.0.0.1:%d/" % port

        def page():
            return urllib.request.urlopen(url, timeout=5).read()
        self.assertIn(b"<html>", page())
        process.stdin.write('{"cmd": "theme", "name": "pink"}\n{"cmd": "theme", "name": "dark"}\n')
        process.stdin.flush()
        deadline = time.time() + 5
        while b'<html class="dark">' not in page():
            self.assertLess(time.time(), deadline)
            time.sleep(0.05)

    def test_the_beta_marks_its_pages(self):
        port = free_port()
        process, events = self.start(port, "--beta", "--theme", "dark")
        events.get(timeout=10)
        url = "http://127.0.0.1:%d/" % port
        page = urllib.request.urlopen(url, timeout=5).read()
        self.assertIn(b'<html class="dark">', page)
        self.assertIn(b'<body class="beta">', page)
        self.assertIn(b"<title>Legacy Remote Beta Features</title>", page)
        self.assertIn(b'content="Legacy Beta"', page)
        self.assertNotIn(b'href="icon.png"', page)
        icon = urllib.request.urlopen(url + "icon-beta.png", timeout=5)
        self.assertEqual(icon.headers["Content-Type"], "image/png")

    def wait_for(self, events, wanted):
        while True:
            event = events.get(timeout=5)
            if event["event"] == "status" and wanted(event):
                return event

    def test_the_app_pauses_the_devices(self):
        process, events = self.start(free_port(), "--paused")    # as it was when the app closed
        status = events.get(timeout=10)
        self.assertIs(status["paused"], True)
        for on in ("false", "true", "false"):
            process.stdin.write('{"cmd": "pause", "on": %s}\n' % on)
            process.stdin.flush()
            after = self.wait_for(events, lambda e: e["paused"] is (on == "true"))
            self.assertEqual(after["code"], status["code"])      # nothing to pair again

    def test_new_code_kicks_out_paired_devices(self):
        port = free_port()
        process, events = self.start(port)
        code = events.get(timeout=10)["code"]

        def pair(with_code):
            body = urllib.parse.urlencode({"code": with_code}).encode()
            try:
                with urllib.request.urlopen("http://127.0.0.1:%d/pair" % port, body, 5) as reply:
                    return json.load(reply)["token"]
            except urllib.error.HTTPError as refused:
                refused.close()
                return None

        def connect(token):
            s = socket.create_connection(("127.0.0.1", port), 5)
            self.addCleanup(s.close)
            s.sendall(("GET /ws?token=%s HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nUpgrade: websocket\r\n"
                       "Connection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: "
                       "dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n" % (token, port)).encode())
            return s

        token = pair(code)
        device = connect(token)
        self.wait_for(events, lambda e: (e["paired"], e["connected"]) == (1, 1))
        self.command(process, "new_code")
        status = self.wait_for(events, lambda e: (e["paired"], e["connected"]) == (0, 0))
        self.assertNotEqual(status["code"], code)
        while device.recv(65536):            # ends when the bridge closes the connection
            pass
        back = connect(token)                # the old token no longer opens the surface
        data = b""
        while True:
            chunk = back.recv(65536)
            if not chunk:
                break
            data += chunk
        self.assertIn(b"unpaired", data)
        self.assertNotIn(b'"state"', data)
        self.assertIsNone(pair(code))        # nor does the old code
        self.assertTrue(pair(status["code"]))

    def test_says_when_the_port_is_taken(self):
        with socket.socket() as other:
            other.bind(("127.0.0.1", 0))
            other.listen(1)
            process, events = self.start(other.getsockname()[1])
            event = events.get(timeout=10)
            self.assertEqual((event["event"], event["in_use"]), ("error", True))
            self.assertEqual(process.wait(timeout=5), 1)


class ThemeTest(unittest.TestCase):
    def test_every_page_hears_of_a_change_once(self):
        bridge = Bridge(".", None)
        sent = []
        bridge._queue = sent.append
        self.assertEqual(bridge.snapshot()["theme"], "grey")
        for name in ("grey", None, 7, "pink", "dark", "dark"):
            bridge.set_theme(name)
        self.assertEqual(sent, [{"t": "theme", "v": "dark"}])
        self.assertEqual(bridge.snapshot()["theme"], "dark")


class MenuPermissionTest(unittest.IsolatedAsyncioTestCase):
    async def test_the_app_is_asked_for_permission_at_every_tap(self):
        asked = []
        bridge = Bridge(".", None, logic_menu=object(), on_no_permission=lambda: asked.append(1))
        bridge.allow_menu(False)
        await bridge._toggle_low_latency()
        await bridge._toggle_low_latency()
        self.assertEqual(len(asked), 2)      # and the menu (a bare object) was never touched

    async def test_removing_the_permission_clears_what_the_pages_show(self):
        bridge = Bridge(".", None, logic_menu=object(), on_no_permission=lambda: None)
        bridge.loop = asyncio.get_running_loop()
        sent = []
        bridge._queue = sent.append
        bridge._set_low_latency(True)
        bridge._show_tempo(120)
        del sent[:]

        def removed_while_reading():
            bridge.loop.call_soon_threadsafe(bridge.allow_menu, False)
            return 121
        reading = asyncio.ensure_future(bridge._menu_call(removed_while_reading))
        self.assertIsNone(await reading)
        self.assertEqual(sent, [{"t": "menu", "v": False},         # Marker and Low Lat hide
                                {"t": "led", "u": 0, "name": "low_latency", "ch": None, "v": 0},
                                {"t": "tempo", "v": None}])
        bridge._set_low_latency(True)           # a late answer doesn't bring it back
        self.assertEqual((bridge.low_latency, bridge.tempo, len(sent)), (None, None, 3))


if __name__ == "__main__":
    unittest.main()
