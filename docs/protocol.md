# Page ⇄ bridge protocol

The page opens a WebSocket to `ws://<mac>:<port>/ws`. All messages are JSON text.

## Page → bridge

One JSON object per message (an array of objects is also accepted).

| Message | Meaning |
|---|---|
| `{"t":"btn","name":"play","down":true}` | Global button pressed / released (`down:false`) |
| `{"t":"btn","name":"mute","ch":0,"down":true}` | Strip button; `name` is `rec`, `solo`, `mute`, `select` or `vpot`; `ch` 0–7 |
| `{"t":"touch","ch":0,"down":true}` | Finger on / off a fader; `ch` 0–7, 8 = master. Send before moving. |
| `{"t":"fader","ch":0,"v":12000}` | Fader position, 0–16383; `ch` 8 = master |
| `{"t":"vpot","ch":0,"d":1}` | Turn a V-Pot; `d` is steps, negative = left (max ±15) |
| `{"t":"jog","d":-2}` | Turn the jog wheel |
| `{"t":"ping","id":1}` | Bridge replies with `{"t":"pong","id":1}` (latency check) |

Global button names: see `BUTTONS` in [`bridge/legacy_remote/mackie.py`](../bridge/legacy_remote/mackie.py),
e.g. `play`, `stop`, `record`, `rewind`, `fast_forward`, `cycle`, `click`, `bank_left`,
`bank_right`, `channel_left`, `channel_right`, `undo`, `save`, `marker`, `shift`.

If a page disconnects while holding a fader or button, the bridge releases it.

## Bridge → page

Every message is a JSON **array** of events. Updates are batched about every 25 ms and
only the latest value per item is sent.

| Event | Meaning |
|---|---|
| `{"t":"state", ...}` | First message after connecting: the full current state (fields below) plus `version` |
| `{"t":"logic","on":true}` | Logic connected / disconnected |
| `{"t":"fader","ch":0,"v":12000}` | Fader moved in Logic (or by another device) |
| `{"t":"led","name":"mute","ch":2,"v":1}` | Button light: `v` 0 off, 1 on, 2 blinking; `ch` is `null` for global buttons |
| `{"t":"lcd","lines":["...","..."]}` | The two 56-character display lines (7 characters per strip) |
| `{"t":"vpot","ch":0,"v":23}` | Raw V-Pot LED ring value from Logic |
| `{"t":"meter","ch":0,"v":9}` | Level meter 0–12 (12 = clip); the page should let it fall on its own |
| `{"t":"tc","text":"  1. 1. 1.  1"}` | Timecode / bars display |
| `{"t":"assign","text":"PN"}` | Two-character assignment display |
| `{"t":"pong","id":1}` | Reply to `ping` |

`state` fields: `logic`, `faders` (9 values), `leds` (object keyed `play`, `mute2`, …),
`lcd` (2 lines), `vpots` (8), `meters` (8), `tc`, `assign`, `version`.
