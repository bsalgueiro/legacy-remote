# Bridge

Runs on the Mac next to Logic Pro. It:

- creates a virtual MIDI port, **Legacy Remote**, that Logic uses as a **Mackie Control** surface,
  plus **Legacy Remote XT 1 … 7** used as **Mackie Control Extenders** (8 more strips each),
- serves the web surface over the local network (plain HTTP, port 8765 by default),
- relays events between connected pages (WebSocket at `/ws`) and Logic, batching updates
  so slow devices aren't flooded.

It uses only the Python 3 standard library: no installs needed. MIDI goes through macOS
CoreMIDI via `ctypes`. Works with the Python that ships with macOS (3.9) and newer.

## Run

Double-click **`Start Legacy Remote.command`** in the project folder, or:

```bash
cd bridge
python3 -m legacy_remote
```

Options: `--port 8765`, `--name "Legacy Remote"` (MIDI port name), `--extenders 7` (0–15; strips =
8 × (1 + extenders), so 64 by default and up to 128), `--host 0.0.0.0`, `--web PATH`, `--debug` (print every message from pages, and what Logic sends back apart from meters and the clock),
and `--no-midi` (run without CoreMIDI, e.g. to work on the page on another OS).

Access: new devices must type the pairing code shown at start-up (see [docs/protocol.md](../docs/protocol.md#connecting-and-pairing)).
Paired devices are kept in `~/Library/Application Support/Legacy Remote/devices.json` (token hashes only).
`--forget-devices` unpairs them all, `--no-auth` turns pairing off, and `--allow-any-address` also accepts
devices outside the local network (loopback, 10/8, 172.16/12, 192.168/16, link-local and IPv6 ULA are
always accepted).

## Tests

```bash
cd bridge
python3 -m unittest discover -s tests -t .
```

## Layout

| File | Purpose |
|---|---|
| `legacy_remote/coremidi.py` | Virtual MIDI source + destination via CoreMIDI (ctypes) |
| `legacy_remote/midiparse.py` | Reassembles MIDI messages (running status, split SysEx) |
| `legacy_remote/mackie.py` | Mackie Control state, handshake and translation (no I/O) |
| `legacy_remote/websocket.py` | Minimal RFC 6455 WebSocket on asyncio (strict about malformed frames) |
| `legacy_remote/server.py` | HTTP static files + WebSocket + batching, with size limits and timeouts |
| `legacy_remote/pairing.py` | Pairing codes, device tokens and the local-network check |
| `legacy_remote/__main__.py` | Command line entry point |

The messages between the page and the bridge are described in [docs/protocol.md](../docs/protocol.md).

## Making a release

1. Set the version in `legacy_remote/__init__.py`.
2. Run `tools/make_release.sh`: it builds `dist/Legacy-Remote.zip` with only what's needed to run
   (no tests or tools), in a **Legacy Remote** folder.
3. Publish it: `gh release create v0.1.0 dist/Legacy-Remote.zip --title "Legacy Remote 0.1.0"`.

Keep the file name `Legacy-Remote.zip`: the download links in the README, guide and webpage point to
`releases/latest/download/Legacy-Remote.zip`, which always serves the newest release.
