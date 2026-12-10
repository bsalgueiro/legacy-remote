import json
import os
import queue
import socket
import subprocess
import sys
import tempfile
import threading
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

    def start(self, port):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        process = subprocess.Popen(
            [sys.executable, "-m", "legacy_remote", "--app", "--no-midi", "--host", "127.0.0.1",
             "--port", str(port)], cwd=BRIDGE, env=dict(os.environ, HOME=home.name),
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

    def wait_for(self, events, wanted):
        while True:
            event = events.get(timeout=5)
            if event["event"] == "status" and wanted(event):
                return event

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


class MenuPermissionTest(unittest.IsolatedAsyncioTestCase):
    async def test_the_app_is_asked_for_permission_at_every_tap(self):
        asked = []
        bridge = Bridge(".", None, logic_menu=object(), on_no_permission=lambda: asked.append(1))
        bridge.allow_menu(False)
        await bridge._toggle_low_latency()
        await bridge._toggle_low_latency()
        self.assertEqual(len(asked), 2)      # and the menu (a bare object) was never touched


if __name__ == "__main__":
    unittest.main()
