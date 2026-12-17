"""Who may use the surface: pairing codes, device tokens and network addresses.

A new device types the short code shown in the bridge window once; it then gets
a long random token, which it keeps (cookie and localStorage) and presents when
it opens the WebSocket. Only a hash of each token is saved, in a small file in
the user's config folder, so devices stay paired across restarts.
"""

import hashlib
import hmac
import ipaddress
import json
import os
import secrets
import sys
import time

CODE_DIGITS = 6
TOKEN_BYTES = 32
MAX_DEVICES = 100
COOKIE = "lr_token"

FREE_TRIES = 5               # wrong codes allowed per address before a pause
FIRST_LOCKOUT = 30.0         # seconds; doubles with each further wrong code
MAX_LOCKOUT = 15 * 60.0
MAX_WRONG_TOTAL = 50         # wrong codes from everyone before pairing turns off until restart

_LOCAL_NETWORKS = [ipaddress.ip_network(n) for n in (
    "127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16",
    "::1/128", "fc00::/7", "fe80::/10")]


def is_local_address(address):
    """Loopback, private (RFC 1918), link-local or IPv6 unique-local."""
    try:
        ip = ipaddress.ip_address(str(address).split("%")[0])
    except ValueError:
        return False
    if ip.version == 6 and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return any(ip in net for net in _LOCAL_NETWORKS if net.version == ip.version)


def default_store_path(folder="Legacy Remote"):
    """Where paired devices are kept. Legacy Remote Beta Features uses its own folder."""
    if sys.platform == "darwin":
        base = os.path.expanduser("~/Library/Application Support")
    else:
        base = os.environ.get("XDG_CONFIG_HOME") or os.path.expanduser("~/.config")
    return os.path.join(base, folder, "devices.json")


def _hash(token):
    return hashlib.sha256(token.encode("utf-8", "replace")).hexdigest()


def new_code():
    return "".join(str(secrets.randbelow(10)) for _ in range(CODE_DIGITS))


def format_code(code):
    half = len(code) // 2
    return code[:half] + " " + code[half:]


def cookie_tokens(header):
    """All lr_token values in a Cookie header."""
    found = []
    for part in (header or "").split(";"):
        name, _, value = part.strip().partition("=")
        if name == COOKIE and value:
            found.append(value.strip('"'))
    return found


class Pairing(object):
    def __init__(self, path=None, log=print, code=None, clock=time.monotonic):
        self.path = path or default_store_path()
        self.log = log
        self.code = code or new_code()
        self.clock = clock
        self.devices = []            # [{"hash": ..., "name": ..., "added": ...}]
        self._failures = {}          # address -> (wrong count, locked until)
        self.wrong_total = 0
        self.load()

    # ----- saved devices -----

    def load(self):
        try:
            with open(self.path, "r") as f:
                data = json.load(f)
            devices = data.get("devices", [])
            self.devices = [d for d in devices
                            if isinstance(d, dict) and isinstance(d.get("hash"), str)]
        except FileNotFoundError:
            self.devices = []
        except (OSError, ValueError, AttributeError) as exc:
            self.log("Could not read the paired devices (%s): pair them again." % exc)
            self.devices = []

    def save(self):
        folder = os.path.dirname(self.path)
        try:
            os.makedirs(folder, mode=0o700, exist_ok=True)
            tmp = self.path + ".tmp"
            fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w") as f:
                json.dump({"version": 1, "devices": self.devices}, f, indent=1)
            os.replace(tmp, self.path)
        except OSError as exc:
            self.log("Could not save the paired devices (%s): they will need the code "
                     "again after a restart." % exc)

    def forget_all(self):
        count = len(self.devices)
        self.devices = []
        self.save()
        return count

    def start_over(self):
        """A new code, and no paired devices. Returns how many were forgotten."""
        old = self.code
        while self.code == old:
            self.code = new_code()
        self._failures.clear()
        self.wrong_total = 0
        return self.forget_all()

    # ----- checks -----

    def token_ok(self, tokens):
        """True if any of the presented tokens belongs to a paired device (constant time)."""
        ok = False
        for token in tokens:
            if not token or len(token) > 200:
                continue
            digest = _hash(token)
            for device in self.devices:
                if hmac.compare_digest(digest, device["hash"]):
                    ok = True
        return ok

    def try_code(self, address, code, name=""):
        """Returns (token or None, seconds to wait or 0)."""
        now = self.clock()
        if self.wrong_total >= MAX_WRONG_TOTAL:
            return None, -1
        count, until = self._failures.get(address, (0, 0.0))
        if now < until:
            return None, int(until - now) + 1
        code = "".join(c for c in str(code) if not c.isspace())[:20]
        if hmac.compare_digest(code.encode("utf-8", "replace"), self.code.encode("ascii")):
            self._failures.pop(address, None)
            return self._add_device(address, name), 0
        count += 1
        self.wrong_total += 1
        wait = 0
        if count >= FREE_TRIES:
            wait = min(MAX_LOCKOUT, FIRST_LOCKOUT * 2 ** (count - FREE_TRIES))
        self._failures[address] = (count, now + wait)
        if len(self._failures) > 1000:       # don't grow without bound
            self._failures.clear()
        if self.wrong_total == MAX_WRONG_TOTAL:
            self.log("Too many wrong pairing codes: pairing is off until the bridge restarts. "
                     "Devices already paired still work.")
        elif count == FREE_TRIES:
            self.log("Several wrong pairing codes from %s: it has to wait before trying again."
                     % address)
        return None, int(wait)

    def _add_device(self, address, name):
        token = secrets.token_urlsafe(TOKEN_BYTES)
        self.devices.append({"hash": _hash(token), "name": str(name)[:120],
                             "added": time.strftime("%Y-%m-%d %H:%M")})
        del self.devices[:-MAX_DEVICES]
        self.save()
        self.log("Paired a new device: %s (%d paired)" % (address, len(self.devices)))
        return token
