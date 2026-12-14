"""Start the bridge: python3 -m legacy_remote [--port 8765] [--name "Legacy Remote"] [--no-auth]"""

import argparse
import asyncio
import errno
import os
import re
import signal
import socket
import subprocess
import sys

from . import __version__
from .pairing import is_local_address
from .server import Bridge, THEMES

DEFAULT_PORT = 8765
DEFAULT_EXTENDERS = 7    # 64 strips
MAX_EXTENDERS = 15       # 128 strips
PERMISSION_POLL = 3      # s between looks at the Accessibility permission (without the app)
DEFAULT_WEB_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "web")


class NullPort(object):
    """Stands in for CoreMIDI when running without MIDI (e.g. to work on the web page)."""

    def __init__(self, index, on_message):
        self.name = "(no MIDI)"

    def send(self, messages):
        pass

    def close(self):
        pass


def _listen_for_theme(bridge):
    """In Terminal, typing a theme's name and Enter changes it on every device."""
    def typed():
        try:
            data = os.read(sys.stdin.fileno(), 1024)
        except OSError:
            data = b""
        if not data:                     # Terminal is gone, or Ctrl+D
            loop.remove_reader(sys.stdin.fileno())
            return
        name = data.decode("utf-8", "replace").strip().lower()
        if name in THEMES:
            bridge.set_theme(name)
            print("Theme: %s" % name)
        elif name:
            print("Type %s and press Enter to change the theme." % " or ".join(THEMES))

    loop = asyncio.get_event_loop()
    try:
        loop.add_reader(sys.stdin.fileno(), typed)
    except (OSError, ValueError, NotImplementedError):
        return False
    return True


def _interface_addresses(ifconfig):
    """The Mac's own addresses on the local network, from ifconfig's output.

    Leaves out loopback, VPN tunnels (point-to-point) and public addresses: devices on the
    Wi-Fi can't use those. Wi-Fi and Ethernet (en0, en1...) win over virtual networks, such as
    a virtual machine's, and those over self-assigned addresses (169.254...).
    """
    found = []
    name, usable = "", False
    for line in ifconfig.splitlines():
        header = re.match(r"(\S+): flags=\w+<([^>]*)>", line)
        if header:
            name, flags = header.group(1), header.group(2).split(",")
            usable = "UP" in flags and "LOOPBACK" not in flags and "POINTOPOINT" not in flags
            continue
        inet = re.match(r"\s+inet (\d+\.\d+\.\d+\.\d+)", line)
        if inet and usable and is_local_address(inet.group(1)):
            address = inet.group(1)
            rank = 2 if address.startswith("169.254.") else 0 if re.match(r"en\d+$", name) else 1
            found.append((rank, address))
    best = min([rank for rank, _ in found] or [0])
    return [address for rank, address in found if rank == best]


def _routed_address():
    """The address the system would use to reach a local network, or None."""
    try:
        # Connecting a UDP socket sends nothing; it only picks the outgoing interface.
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            return s.getsockname()[0]
    except OSError:
        return None


def _lan_addresses(allow_any=False):
    names = []
    try:
        local = subprocess.check_output(["scutil", "--get", "LocalHostName"],
                                        stderr=subprocess.DEVNULL).decode().strip()
        if local:
            names.append(local + ".local")
    except (OSError, subprocess.CalledProcessError):
        pass
    try:
        addresses = _interface_addresses(subprocess.check_output(
            ["/sbin/ifconfig"], stderr=subprocess.DEVNULL).decode("utf-8", "replace"))
    except (OSError, subprocess.CalledProcessError):
        addresses = []
    if not addresses:
        routed = _routed_address()
        if routed and (allow_any or is_local_address(routed)):
            addresses = [routed]
    return names + addresses


def main(argv=None):
    parser = argparse.ArgumentParser(prog="legacy_remote", description="Legacy Remote bridge")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help="web port (default %d)" % DEFAULT_PORT)
    parser.add_argument("--host", default="0.0.0.0", help="address to listen on (default: all)")
    parser.add_argument("--name", default="Legacy Remote", help="MIDI port name shown in Logic")
    parser.add_argument("--data-folder", default="Legacy Remote", metavar="NAME",
                        help="folder in Application Support (or ~/.config) where paired devices are kept"
                        " (default: Legacy Remote)")
    parser.add_argument("--web", default=DEFAULT_WEB_DIR, help="folder with the web surface")
    parser.add_argument("--no-midi", action="store_true", help="run without a MIDI port")
    parser.add_argument("--debug", action="store_true", help="print every message from the pages")
    parser.add_argument("--extenders", type=int, default=DEFAULT_EXTENDERS, metavar="N",
                        help="extra 8-strip units for Logic, 0-%d (default %d: %d strips in all)"
                        % (MAX_EXTENDERS, DEFAULT_EXTENDERS, 8 * (1 + DEFAULT_EXTENDERS)))
    parser.add_argument("--no-auth", action="store_true",
                        help="no pairing code: any device on your network can use the surface")
    parser.add_argument("--forget-devices", action="store_true",
                        help="unpair all devices (they need the code again), then start")
    parser.add_argument("--allow-any-address", action="store_true",
                        help="also accept devices outside your local network (e.g. over a VPN)")
    parser.add_argument("--paused", action="store_true", help=argparse.SUPPRESS)    # for the Mac app
    parser.add_argument("--theme", choices=THEMES, default=THEMES[0],
                        help="theme of the surface on every device (default %s)" % THEMES[0])
    parser.add_argument("--app", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--beta", action="store_true", help=argparse.SUPPRESS)    # Beta Features app
    args = parser.parse_args(argv)
    if not 0 <= args.extenders <= MAX_EXTENDERS:
        parser.error("--extenders must be between 0 and %d" % MAX_EXTENDERS)

    # Show output right away even when not attached to a terminal, and stop
    # cleanly on SIGTERM as well as Ctrl+C.
    try:
        sys.stdout.reconfigure(line_buffering=True)
    except AttributeError:
        pass

    def _terminate(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, _terminate)

    if args.no_midi:
        factory = NullPort
    else:
        if sys.platform != "darwin":
            parser.error("MIDI needs macOS (CoreMIDI); use --no-midi to run without it")
        from .coremidi import VirtualPort

        def factory(index, on_message):
            name = args.name if index == 0 else "%s XT %d" % (args.name, index)
            return VirtualPort(name, on_message)

    link = None
    if args.app:
        from .app_link import AppLink
        link = AppLink()
    log = link.log if link else print

    menu = None
    if sys.platform == "darwin" and not args.no_midi:
        from .logic_menu import LogicMenu
        menu = LogicMenu()
    from .pairing import Pairing, default_store_path, format_code
    pairing = None
    if not args.no_auth or args.forget_devices:
        pairing = Pairing(default_store_path(args.data_folder), log=log)
    if args.forget_devices:
        count = pairing.forget_all()
        log("Forgot %d paired device%s." % (count, "" if count == 1 else "s"))
    if args.no_auth:
        pairing = None
    bridge = Bridge(args.web, factory, debug=args.debug, extenders=args.extenders,
                    logic_menu=menu, pairing=pairing, allow_any_address=args.allow_any_address,
                    log=log, on_no_permission=(lambda: link.emit("permission")) if link else None)
    bridge.set_theme(args.theme)
    bridge.beta = args.beta
    bridge.paused = args.paused and args.app     # in Terminal nothing could resume it
    if link:
        bridge.allow_menu(False)         # until the app says macOS allows it
    elif menu:
        from .accessibility import allowed
        bridge.allow_menu(allowed())     # in Terminal: Terminal's permission (Marker, Low Lat)

    async def follow_permission():
        # In Terminal no app says when the permission changes: look now and then (it's cheap),
        # so that Marker and Low Lat appear once it's granted, without a restart.
        while True:
            await asyncio.sleep(PERMISSION_POLL)
            now = allowed()
            if now != bridge.menu_allowed:
                bridge.allow_menu(now)

    async def run():
        server = await bridge.start(args.host, args.port)
        if menu and not link:
            asyncio.ensure_future(follow_permission())
        if link:
            async with server:
                await link.run(bridge, pairing, args.port,
                               lambda: _lan_addresses(args.allow_any_address))
        print("Legacy Remote %s" % __version__)
        names = ", ".join(u.port.name for u in bridge.units)
        print("MIDI ports: %s (%d strips)" % (names, 8 * len(bridge.units)))
        print("")
        print("Open one of these addresses on your iPad, tablet or PC:")
        for name in _lan_addresses(args.allow_any_address):
            print("    http://%s:%d" % (name, args.port))
        print("")
        if pairing:
            print("Pairing code for new devices:  %s" % format_code(pairing.code))
            print("(%d device%s already paired)" % (len(pairing.devices),
                                                   "" if len(pairing.devices) == 1 else "s"))
        else:
            print("Pairing is off (--no-auth): any device on your network can use the surface.")
        print("")
        if sys.stdin and sys.stdin.isatty() and _listen_for_theme(bridge):
            print("Theme: %s. Type %s and press Enter to change it on every device."
                  % (bridge.theme, " or ".join(THEMES)))
        print("Press Ctrl+C to stop.")
        async with server:
            await server.serve_forever()

    try:
        asyncio.run(run())
    except KeyboardInterrupt:
        if not link:
            print("\nStopped.")
    except OSError as exc:
        if link:
            link.emit("error", text=str(exc), in_use=exc.errno == errno.EADDRINUSE)
        else:
            print("Could not start: %s" % exc)
        return 1
    finally:
        bridge.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
