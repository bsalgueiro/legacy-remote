# Bridge

Runs on the Mac next to Logic Pro. It:

- creates a virtual MIDI port, **Legacy Remote**, that Logic uses as a **Mackie Control** surface,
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

Options: `--port 8765`, `--name "Legacy Remote"` (MIDI port name), `--host 0.0.0.0`,
`--web PATH`, and `--no-midi` (run without CoreMIDI, e.g. to work on the page on another OS).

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
| `legacy_remote/websocket.py` | Minimal RFC 6455 WebSocket on asyncio |
| `legacy_remote/server.py` | HTTP static files + WebSocket + batching |
| `legacy_remote/__main__.py` | Command line entry point |

The messages between the page and the bridge are described in [docs/protocol.md](../docs/protocol.md).
