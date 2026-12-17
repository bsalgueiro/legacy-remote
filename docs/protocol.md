# Page ⇄ bridge protocol

The page opens a WebSocket to `ws://<mac>:<port>/ws`. All messages are JSON text.

## Connecting and pairing

The page files (`/`, `/surface.js`, …) are served to anyone allowed to connect: they're the
same open-source files as in this repository and hold nothing private. Only the WebSocket, which
is what controls Logic, needs a paired device. I kept it that way for old browsers. iOS
home-screen apps can lose cookies, and private browsing on old Safari has no localStorage, so the
page must always be able to load and show the pairing screen.

1. **Address check.** The bridge only accepts connections from loopback, private IPv4
   (10/8, 172.16/12, 192.168/16), link-local (169.254/16, fe80::/10) and IPv6 unique-local
   (fc00::/7) addresses. Others are dropped (`--allow-any-address` turns this off).
2. **Origin check.** If the WebSocket handshake (or `POST /pair`) has an `Origin` header, it must
   be `http://` + the `Host` header. That stops a page on another website from driving the
   surface through the visitor's browser. Requests without `Origin` (not from a browser) pass.
3. **Pairing.** At start-up the bridge prints a 6-digit code. A device sends it with
   `POST /pair` (`Content-Type: application/x-www-form-urlencoded`, body `code=123456`, at most
   1 KB):
   - `200 {"ok":true,"token":"…"}` plus `Set-Cookie: lr_token=…` (HttpOnly, ~10 years). The page
     also keeps the token in localStorage.
   - `403 {"ok":false}`: wrong code.
   - `429 {"ok":false,"wait":30}`: too many wrong codes from this address. After 5 wrong codes
     it must wait 30 s, doubling with each further wrong code (up to 15 min).
   - `429 {"ok":false}` (no `wait`): 50 wrong codes in all; pairing is off until the bridge
     restarts. Paired devices keep working.

   The QR code in the app's window holds `http://<address>:<port>/#pair=<code>`. The page takes the code
   out of the address and, if the bridge answers `unpaired`, sends it with `POST /pair` by itself, once.

   With `--no-auth`, `POST /pair` answers `{"ok":true,"open":true}` and no token is needed.
4. **Token.** The WebSocket handshake must carry a paired token, as the `lr_token` cookie or as
   `/ws?token=…` (the page sends both when it can). Tokens are 32 random bytes; the bridge
   saves only their SHA-256 hashes (`~/Library/Application Support/Legacy Remote/devices.json`)
   and compares in constant time. Without a valid token, the bridge completes the handshake,
   sends `[{"t":"unpaired"}]` and closes with code **4001**. The page then shows the pairing
   screen and connects again once paired.

## Limits

A broken or hostile client only ever loses its own connection. Logic, the MIDI ports and
other pages carry on.

| Limit | Value |
|---|---|
| Request headers | 16 KB, 100 lines, sent within 10 s |
| Connections at once | 128 sockets, 32 connected pages. From one address, 24 sockets besides its connected pages |
| WebSocket message | 64 KB (after joining fragments, at most 1024). Text only, masked, valid UTF-8, RFC 6455 framing; anything else closes that connection |
| Silence | A page that sends nothing for 120 s is disconnected (the page pings every 5 s) |
| Events | 100 per message, about 1000 per second per page (bursts of 2000); extra events are dropped |
| Slow readers | A page that doesn't take an update within 2 s is disconnected; each page has its own queue |

Events with wrong types or out-of-range values (`ch` as a string, `u` past the last unit,
`NaN`, a missing field, …) are ignored. Problems are logged by the bridge (in the app: Window → Log) at most once
a minute per kind and address.

The bridge emulates several Mackie units: unit `u` = 0 is the main Mackie Control
(8 strips, master fader, transport), units 1, 2, … are extenders (8 more strips each).
Strip and fader messages carry `u` (default 0) and `ch` 0–7 within that unit.

## Page → bridge

One JSON object per message (an array of objects is also accepted).

| Message | Meaning |
|---|---|
| `{"t":"btn","name":"play","down":true}` | Global button pressed / released (`down:false`) |
| `{"t":"btn","u":1,"name":"mute","ch":0,"down":true}` | Strip button; `name` is `rec`, `solo`, `mute`, `select` or `vpot` |
| `{"t":"btn","name":"low_latency","down":true}` | Not Mackie Control: the bridge toggles Low Latency Monitoring Mode in Logic's Record menu (macOS Accessibility) and reports its state as the `low_latency` LED |
| `{"t":"btn","name":"unmute_all","down":true}` | Not Mackie Control: the bridge unmutes every track (Option + a lit Mute). Nothing happens if none is muted. Its LED is on while any is |
| `{"t":"btn","name":"solo_any","down":true}` | Not Mackie Control: the bridge clears every solo or, with none, brings the last ones back; without any to bring back, it solos the selected track. Its LED is on while any track is soloed |
| `{"t":"tempo","v":120.5}` | Not Mackie Control: change the project's tempo (5–990 BPM). Logic only moves in steps of 1 BPM, so it ends up at the nearest it can reach: send whole tempos, or the current one ± whole BPM. The bridge answers with the `tempo` Logic shows afterwards; of several quick requests, only the newest counts |
| `{"t":"touch","u":1,"ch":0,"down":true}` | Finger on / off a fader; master = `u` 0, `ch` 8. Send before moving. |
| `{"t":"fader","u":1,"ch":0,"v":12000}` | Fader position, 0–16383 |
| `"sends":true` in `touch` / `fader` / `vpot`, and in `btn` for a knob | The fader is a send of the selected track: Logic's "All Sends" view (`assign` is `DL`) puts them on the first eight faders. The first eight knobs walk through its destinations, and pressing one takes the destination shown. The bridge drops messages that don't match Logic's view, so a finger left on a volume fader can't move a send. In that view it also drops `mute`, `solo`, `unmute_all` and `solo_any`: Logic uses Mute and Solo for the sends there |
| `{"t":"vpot","u":1,"ch":0,"d":1}` | Turn a V-Pot; `d` is steps, negative = left (max ±15) |
| `{"t":"log","msg":"…"}` | Printed in the bridge's log (the page reports its errors this way) |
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
| `{"t":"led","name":"mute","ch":2,"v":1}` | Button light: `v` 0 off, 1 on, 2 blinking; `ch` is `null` for global buttons, and for `smpte` and `beats`, the position display's lights |
| `{"t":"lcd","lines":["...","..."]}` | The two 56-character display lines (7 characters per strip) |
| `{"t":"vpot","ch":0,"v":23}` | Raw V-Pot LED ring value from Logic |
| `{"t":"meter","ch":0,"v":9}` | Level meter 0–12 (12 = 0 dB, the top); the page should let it fall on its own |
| `{"t":"over","ch":0}` | The track went over 0 dB (Logic's overload); the page keeps it until its peaks are reset |
| `{"t":"tc","text":"  1. 1. 1.  1"}` | Timecode / bars display |
| `{"t":"inputs","v":{"24":["Reverb"]}}` | Which tracks each bus goes to (bus number → names). The bridge reads them from Logic's track Input view when a page presses Send, at most every 30 seconds, and holds the displays back meanwhile. Also in `state` |
| `{"t":"names","u":0,"v":"Kick   Snare  …"}` | A unit's track names, 7 characters each, as the Volume view shows them, without the messages Logic writes over them for a moment ("Solo"). Use these rather than `lcd`'s first line |
| `{"t":"theme","v":"dark"}` | The theme chosen on the Mac, for every page: `grey` (default) or `dark` |
| `{"t":"paused","v":true}` | The devices are paused on the Mac: until `false`, the bridge ignores everything a page sends except `ping` and `log`. It lets go of whatever the pages were holding |
| `{"t":"tempo","v":120.5}` | The project's tempo in BPM, or `null` while the bridge can't tell |
| `{"t":"tempo_refused","reason":"multiple"}` | Only to the page that asked: the project has tempo changes, so Logic didn't take the new tempo. With `"reason":"screen"`, the bridge couldn't reach it because the Mac's screen is off or locked |
| `{"t":"assign","text":"PN"}` | Two-character assignment display |
| `{"t":"pong","id":1}` | Reply to `ping` (`id` echoed if it is a number or a string) |
| `{"t":"unpaired"}` | The device isn't paired: show the pairing screen (the connection then closes with code 4001) |

Every event from a unit carries its `u`. `lcd` lines belong to that unit's 8 strips.

`state` fields: `logic`, `tc`, `assign`, `tempo`, `theme`, `paused`, `inputs`, `names` (one line per unit, `null` until the bridge
has seen it), `version`, and `units`: one object per unit with
`faders` (9 values; index 8 is the master on unit 0; `null` while Logic has not sent that
position yet, so the page must not move it), `leds` (keyed `play`, `mute2`, …),
`lcd` (2 lines), `vpots` (8) and `meters` (8).
