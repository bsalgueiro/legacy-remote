"""Pairing: only devices that typed the code (or were paired before) get the surface."""

import asyncio
import json
import os
import shutil
import struct
import tempfile
import unittest

from legacy_remote import server as server_module
from legacy_remote import pairing as pairing_module
from legacy_remote.pairing import Pairing, is_local_address, cookie_tokens
from legacy_remote.server import Bridge

from .test_bridge import FakePort, FakePage
from .test_robustness import ws_request

WEB = os.path.join(os.path.dirname(__file__), "..", "..", "web")


class Clock(object):
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class PairingUnitTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.path = os.path.join(self.dir, "sub", "devices.json")
        self.logs = []
        self.clock = Clock()

    def tearDown(self):
        shutil.rmtree(self.dir)

    def make(self):
        return Pairing(self.path, log=self.logs.append, code="123456", clock=self.clock)

    def test_code_gives_a_token_that_survives_a_restart(self):
        p = self.make()
        token, wait = p.try_code("10.0.0.2", " 123 456 ", "iPad")
        self.assertTrue(token and len(token) > 40)
        self.assertTrue(p.token_ok([token]))
        self.assertFalse(p.token_ok(["nope", "", "x" * 5000]))
        # Only a hash is saved, privately
        saved = open(self.path).read()
        self.assertNotIn(token, saved)
        self.assertEqual(os.stat(self.path).st_mode & 0o777, 0o600)
        again = Pairing(self.path, log=self.logs.append)
        self.assertTrue(again.token_ok(["bad", token]))
        self.assertNotEqual(again.code, "")
        self.assertEqual(again.forget_all(), 1)
        self.assertFalse(Pairing(self.path).token_ok([token]))

    def test_wrong_codes_are_rate_limited_per_address(self):
        p = self.make()
        for _ in range(pairing_module.FREE_TRIES - 1):
            self.assertEqual(p.try_code("10.0.0.9", "000000"), (None, 0))
        token, wait = p.try_code("10.0.0.9", "000000")
        self.assertIsNone(token)
        self.assertEqual(wait, pairing_module.FIRST_LOCKOUT)
        # Even the right code waits now; another address doesn't
        self.assertEqual(p.try_code("10.0.0.9", "123456")[0], None)
        self.assertTrue(p.try_code("10.0.0.10", "123456")[0])
        self.clock.now += pairing_module.FIRST_LOCKOUT + 1
        self.assertEqual(p.try_code("10.0.0.9", "999999"), (None, 2 * pairing_module.FIRST_LOCKOUT))
        self.clock.now += 1000
        self.assertTrue(p.try_code("10.0.0.9", "123456")[0])

    def test_too_many_wrong_codes_turn_pairing_off(self):
        p = self.make()
        for i in range(pairing_module.MAX_WRONG_TOTAL):
            p.try_code("10.1.%d.%d" % (i // 200, i % 200), "000000")
        self.assertEqual(p.try_code("10.9.9.9", "123456"), (None, -1))
        self.assertEqual(len([m for m in self.logs if "pairing is off" in m]), 1)

    def test_corrupt_file(self):
        os.makedirs(os.path.dirname(self.path))
        for content in ["{not json", "[1,2]", '{"devices": [1, {"hash": 5}, "x"]}']:
            with open(self.path, "w") as f:
                f.write(content)
            p = self.make()
            self.assertEqual(p.devices, [])
            self.assertFalse(p.token_ok(["x"]))

    def test_local_addresses(self):
        for a in ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.20",
                  "169.254.3.4", "::1", "fe80::1%en0", "fd12:3456::1", "::ffff:192.168.1.2"]:
            self.assertTrue(is_local_address(a), a)
        for a in ["8.8.8.8", "172.32.0.1", "100.64.0.1", "2001:db8::1", "::ffff:8.8.8.8",
                  "?", "", None, "garbage"]:
            self.assertFalse(is_local_address(a), a)

    def test_cookie_parsing(self):
        self.assertEqual(cookie_tokens('a=1; lr_token=abc; lr_token="def"; b'), ["abc", "def"])
        self.assertEqual(cookie_tokens(None), [])

    def test_beta_keeps_its_own_devices(self):
        stable = pairing_module.default_store_path()
        beta = pairing_module.default_store_path("Legacy Remote Beta Features")
        self.assertEqual(os.path.basename(os.path.dirname(stable)), "Legacy Remote")
        self.assertEqual(os.path.basename(os.path.dirname(beta)), "Legacy Remote Beta Features")
        self.assertEqual(os.path.dirname(os.path.dirname(stable)), os.path.dirname(os.path.dirname(beta)))


class PairingBridgeTest(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.dir = tempfile.mkdtemp()
        self.logs = []
        self.pairing = Pairing(os.path.join(self.dir, "devices.json"), log=self.logs.append,
                               code="424242")
        self.bridge = Bridge(WEB, FakePort, log=self.logs.append, pairing=self.pairing)
        self.server = await self.bridge.start("127.0.0.1", 0)
        self.port = self.server.sockets[0].getsockname()[1]

    async def asyncTearDown(self):
        self.server.close()
        await self.server.wait_closed()
        self.bridge.close()
        shutil.rmtree(self.dir)

    async def request(self, data):
        reader, writer = await asyncio.open_connection("127.0.0.1", self.port)
        writer.write(data)
        try:
            return await asyncio.wait_for(reader.read(), 3)
        except ConnectionResetError:
            return b""
        finally:
            writer.close()

    async def pair(self, code, origin=None):
        body = ("code=%s" % code).encode()
        extra = "Origin: %s\r\n" % origin if origin else ""
        answer = await self.request(("POST /pair HTTP/1.1\r\nHost: x\r\n%sContent-Type: "
                                     "application/x-www-form-urlencoded\r\nContent-Length: %d"
                                     "\r\n\r\n" % (extra, len(body))).encode() + body)
        head, _, body = answer.partition(b"\r\n\r\n")
        return head, json.loads(body.decode()) if body.startswith(b"{") else body

    async def test_unpaired_page_is_asked_for_the_code(self):
        # The page files themselves are public (they hold nothing private)...
        answer = await self.request(b"GET / HTTP/1.1\r\nHost: x\r\n\r\n")
        self.assertTrue(answer.startswith(b"HTTP/1.1 200"))
        # ...but the surface isn't
        reader, writer = await asyncio.open_connection("127.0.0.1", self.port)
        writer.write(ws_request())
        await reader.readuntil(b"\r\n\r\n")
        rest = await asyncio.wait_for(reader.read(), 2)
        writer.close()
        self.assertIn(b'[{"t":"unpaired"}]', rest)
        self.assertIn(b"\x88", rest)                         # close frame...
        self.assertIn(struct.pack(">H", 4001), rest)          # ...with code 4001
        self.assertEqual(len(self.bridge.clients), 0)
        self.assertNotIn(b'"state"', rest)

    async def test_pairing_then_cookie_or_query_token(self):
        head, data = await self.pair("111111", origin="http://x")
        self.assertTrue(head.startswith(b"HTTP/1.1 403"))
        self.assertEqual(data, {"ok": False})
        head, data = await self.pair("424242", origin="http://evil.example")
        self.assertTrue(head.startswith(b"HTTP/1.1 403"))
        head, data = await self.pair("424242", origin="http://x")
        self.assertTrue(head.startswith(b"HTTP/1.1 200"), head)
        token = data["token"]
        self.assertIn(("Set-Cookie: lr_token=%s;" % token).encode(), head)
        self.assertIn(b"HttpOnly", head)
        self.assertTrue(any("Paired a new device" in m for m in self.logs))

        for how in ("cookie", "query"):
            page = FakePage()
            page.reader, page.writer = await asyncio.open_connection("127.0.0.1", self.port)
            request = ws_request(extra="Cookie: lr_token=%s\r\n" % token if how == "cookie" else "")
            if how == "query":
                request = request.replace(b"GET /ws ", ("GET /ws?token=%s " % token).encode())
            page.writer.write(request)
            self.assertTrue((await page.reader.readuntil(b"\r\n\r\n")).startswith(b"HTTP/1.1 101"))
            hello = (await asyncio.wait_for(page.receive(), 2))[0]
            self.assertEqual(hello["t"], "state", how)
            page.close()

    async def test_wrong_codes_lock_out(self):
        for _ in range(pairing_module.FREE_TRIES):
            await self.pair("000000")
        head, data = await self.pair("424242")
        self.assertTrue(head.startswith(b"HTTP/1.1 429"))
        self.assertGreater(data["wait"], 0)

    async def test_bad_pairing_requests(self):
        for data in [b"GET /pair HTTP/1.1\r\n\r\n",
                     b"POST /pair HTTP/1.1\r\n\r\n",
                     b"POST /pair HTTP/1.1\r\nContent-Length: -5\r\n\r\n",
                     b"POST /pair HTTP/1.1\r\nContent-Length: 999999\r\n\r\n",
                     b"POST /pair HTTP/1.1\r\nTransfer-Encoding: chunked\r\nContent-Length: 3\r\n\r\n",
                     b"POST /pair HTTP/1.1\r\nContent-Length: 6\r\n\r\n\xff\xfe\x00==="]:
            answer = await self.request(data)
            self.assertTrue(answer.startswith(b"HTTP/1.1 4"), (data, answer[:40]))
        timeout = server_module.REQUEST_TIMEOUT
        server_module.REQUEST_TIMEOUT = 0.2
        try:   # a body that never comes
            answer = await self.request(b"POST /pair HTTP/1.1\r\nContent-Length: 10\r\n\r\nco")
            self.assertEqual(answer, b"")
        finally:
            server_module.REQUEST_TIMEOUT = timeout
        self.assertEqual(self.pairing.devices, [])

    async def test_other_networks_are_refused(self):
        server_module_is_local = server_module.is_local_address
        server_module.is_local_address = lambda address: False
        try:
            answer = await self.request(b"GET / HTTP/1.1\r\n\r\n")
            self.assertEqual(answer, b"")
            self.assertTrue(any("isn't on your local network" in m for m in self.logs))
            self.bridge.allow_any_address = True
            answer = await self.request(b"GET / HTTP/1.1\r\n\r\n")
            self.assertTrue(answer.startswith(b"HTTP/1.1 200"))
        finally:
            server_module.is_local_address = server_module_is_local


if __name__ == "__main__":
    unittest.main()
