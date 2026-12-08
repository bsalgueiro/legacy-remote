# Page ⇄ bridge protocol

The page opens a WebSocket to `ws://<mac>:<port>/ws`. All messages are JSON text.

The bridge emulates several Mackie units: unit `u` = 0 is the main Mackie Control
(8 strips, master fader, transport), units 1, 2, … are extenders (8 more strips each).
Strip and fader messages carry `u` (default 0) and `ch` 0–7 within that unit.

## Page → bridge

One JSON object per message (an array of objects is also accepted).

| Message | Meaning |
|---|---|
| `{"t":"btn","name":"play","down":true}` | Global button pressed / released (`down:false`) |
| `{"t":"btn","u":1,"name":"mute","ch":0,"down":true}` | Strip button; `name` is `rec`, `solo`, `mute`, `select` or `vpot` |
| `{"t":"btn","name":"low_latency","down":true}` | Not Mackie Control: the bridge toggles Low Latency Monitoring Mode in Logic's Record menu (macOS UI scripting) and reports its state as the `low_latency` LED |
| `{"t":"touch","u":1,"ch":0,"down":true}` | Finger on / off a fader; master = `u` 0, `ch` 8. Send before moving. |
| `{"t":"fader","u":1,"ch":0,"v":12000}` | Fader position, 0–16383 |
| `{"t":"vpot","u":1,"ch":0,"d":1}` | Turn a V-Pot; `d` is steps, negative = left (max ±15) |
| `{"t":"log","msg":"…"}` | Printed in the bridge window (the page reports its errors this way) |
| `{"t":"jog","d":-2}` | Turn the jog wheel |
| `{"t":"ping","id":1}` | Bridge replies with `{"t":"pong","id":1}` (latency check) |

Global button names: see `BUTTONS` in [`bridge/legacy_remote/mackie.py`](../bridge/legacy_remote/mackie.py),
e.g. `play`, `stop`, `record`, `rewind`, `fast_forward`, `cycle`, `click`, `bank_left`,
`bank_right`, `channel_left`, `channel_right`, `undo`, `save`, `marker`, `shift`.

If a page disconnects while holding a fader or button, the bridge releases it.

Logic only sends a fader's position when it moves or when a surface connects. So at
start-up, and when a page touches a fader whose position is unknown (at most every 2 s),
the bridge sends Logic a Mackie "host connection query" (SysEx `01`). Logic answers with
the handshake and then sends its whole state again.

## Bridge → page

Every message is a JSON **array** of events. Updates are batched about every 25 ms and
only the latest value per item is sent.

| Event | Meaning |
|---|---|
| `{"t":"state", ...}` | First message after connecting: the full current state (fields below) |
| `{"t":"logic","on":true}` | Logic connected / disconnected |
| `{"t":"fader","ch":0,"v":12000}` | Fader moved in Logic (or by another device) |
| `{"t":"led","name":"mute","ch":2,"v":1}` | Button light: `v` 0 off, 1 on, 2 blinking; `ch` is `null` for global buttons |
| `{"t":"lcd","lines":["...","..."]}` | The two 56-character display lines (7 characters per strip) |
| `{"t":"vpot","ch":0,"v":23}` | Raw V-Pot LED ring value from Logic |
| `{"t":"meter","ch":0,"v":9}` | Level meter 0–12 (12 = clip); the page should let it fall on its own |
| `{"t":"tc","text":"  1. 1. 1.  1"}` | Timecode / bars display |
| `{"t":"assign","text":"PN"}` | Two-character assignment display |
| `{"t":"pong","id":1}` | Reply to `ping` |

Every event from a unit carries its `u`. `lcd` lines belong to that unit's 8 strips.

`state` fields: `logic`, `tc`, `assign`, `version`, and `units`: one object per unit with
`faders` (9 values; index 8 is the master on unit 0; `null` while Logic has not sent that
position yet, so the page must not move it), `leds` (keyed `play`, `mute2`, …),
`lcd` (2 lines), `vpots` (8) and `meters` (8).
