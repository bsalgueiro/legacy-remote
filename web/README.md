# Web surface

The control page shown on the device, served by the bridge.

| File | Purpose |
|---|---|
| `index.html` | Page shell and home-screen (web app) settings |
| `style.css` | Look and feel |
| `pair.js` | Pairing screen: asks a new device for the code shown in the app's window (or in Terminal), or takes it from the scanned QR code (tested by `node tools/test_pair.js`) |
| `connection.js` | WebSocket connection to the bridge, auto-reconnect, latency ping |
| `surface.js` | Builds the strips and bars, handles touch/mouse, applies updates from Logic |
| `display.js` | Reads Logic's displays: names and values without overlays, menus or messages, and which view Logic is in (tested by `node tools/test_display.js`) |
| `sends.js` | Opening Logic's view of the selected track's sends, and knowing when it's open |
| `sendpicker.js` | The list of buses for a send (those that go to a track, the rest behind "Other Buses", in groups of 32), and getting Logic to the one picked |
| `sendknobs.js` | The Sends view: a knob for each send of the selected track |
| `plugins.js` | The Plug-ins view: the selected track's plug-ins as Logic's channel strip, their settings as knobs and buttons (`plugui.js`), and which plug-ins open in a view of their own |
| `eq.js` | Channel EQ graph: reads the EQ's values from Logic's displays, draws the curve, turns drags into V-Pot turns |
| `plugui.js` | Controls that look like Logic's plug-in windows (knobs, buttons, sliders, meters), shared by the plug-in views below |
| `comp.js` | The Compressor laid out like Logic's window: Circuit Type buttons, Meter and Graph, knobs |
| `gate.js` | The Noise Gate laid out like Logic's window |
| `deess.js` | DeEsser 2 laid out like Logic's window, with its meters |
| `limit.js` | The Adaptive Limiter laid out like Logic's window, with its meters |
| `gain.js` | The Gain plug-in laid out like Logic's window |
| `tempo.js` | The tempo in the top bar, its keypad and tap tempo |
| `timeline.js` | The timeline: a ruler of bars opened from the bar position, which moves the playhead with the jog wheel (tested by `node tools/test_display.js`) |
| `automation.js` | The AUTO button: the automation modes, and asking on the device before Write |
| `icon.png` | Home-screen icon (drawn in `tools/icon.svg`, rebuilt by `tools/make_icon.sh`) |

## Controls

- **Scrolling**: swipe across the track names at the bottom to move through the strips. The overview
  above them shows every track (a small meter, its number lit for Mute and Solo, a red cap once it
  clipped); drag, flick or tap it to move. The master stays on the right.
- **Fader scale**: dB marks left of each meter (ticks only on narrow screens). The positions come from
  Logic's own readout (`DB_POINTS` in `surface.js`); marks below -8 dB and above +1 dB are still
  estimates. The scale is drawn once into an image shared by all strips, to stay light on old devices.
- **|◀ (go to beginning)**: moves the playhead to the project start, or to the cycle start when
  Cycle is on (it presses Stop twice, Logic's Mackie mapping). If Logic was playing, it keeps playing.
- **Unused strips are hidden**: strips after your last track in Logic (blank name and value) don't
  show. New tracks appear at once; strips are hidden after staying empty for a second, so they
  don't flicker when Logic briefly clears its display.
- **Faders**: drag anywhere in the lower part of a strip. Movement is relative, so touching
  doesn't make the fader jump. Logic's own fader moves are ignored while your finger is on it.
- **V-Pots** (round knobs): drag up/down to turn; tap to press (e.g. reset pan). While one is held, its
  value (the pan) shows on it, and stays a second after the finger lifts, for Logic's last value.
- **Plug-ins view**: `readPlugin()` in `display.js` says what Logic's displays hold (every track's
  plug-ins, the selected track's, or a plug-in's settings), and `plugins.js` waits until they are still
  before it shows them or presses the next button. "P1" means every track's first insert, but also the
  plug-in open in slot 1. After opening a plug-in Logic can repeat the first unit's values on the others,
  and after a turn it can put the old value back: pressing Name/Value twice has it redraw them all. In the
  list, a tile's On/Off switch sends Shift + that slot's knob, Logic's plug-in mute; Logic marks a plug-in
  that is off with "*". `tools/demo_logic.py` does all this the way Logic was recorded doing it.
- **EQ graph**: when the displays show a Channel EQ (from the Plug-ins view, through EQ pressed
  twice), `eq.js` covers the panel with a graph. It finds each parameter by its short name
  ("Peak1F", "Pea1Ga", …) and moves a band by
  setting a target and turning that V-Pot until Logic reports the closest value: step sizes vary
  and Logic turns further when several steps are sent at once. `python3 tools/demo_logic.py --eq`
  simulates it.
- **Tempo**: tap the number in the top bar for the keypad: + and − step by 1 BPM, or type a whole number.
  Tap sets it by tapping in time: from the second tap, the average of the last 4 gaps, in whole BPM; a
  pause over 2 s or closing the keypad starts over. The bridge reads and changes it in Logic's control bar (tested by `node tools/test_tempo.js`).
- **Sends view**: Logic's "All Sends" layout (`DL`): its first eight knobs are the sends' buses and its
  first eight faders their levels. A Mackie Control can't name a bus, so `sendpicker.js` turns the knob,
  reads where Logic got to, and presses it only once Logic shows the right one.
- **RESET and SOLO above the master** clear every mute, and turn the solos off and back on (RESET is RST on phones). The bridge does the work (`mutesolo.py`).
  The strips' MUTE and SOLO aren't shown in Sends: Logic uses them for the sends there.
- **Track names** come from the bridge (`names` in the protocol), because Logic writes messages over
  them and doesn't show them in Sends and Plug-ins.
- **Buttons** light up according to Logic; blinking means Logic is waiting (e.g. record arm).
- **Status** (top left): red = no bridge, yellow = bridge but no Logic, green = connected, with round-trip time.

## Trying it without Logic

`python3 tools/demo_logic.py` runs the bridge with a simulated Logic session (no MIDI), at
http://localhost:8799. It doesn't ask for a pairing code unless you add `--pairing`, `--theme dark`
starts it in Dark, and `--full` puts a track on every strip. `python3 tools/screenshots.py` then retakes the
screenshots in `docs/images/` with headless Google Chrome, including the Sends, Plug-ins and EQ
views and the tempo keypad (it taps the page first).

## Compatibility rules (v1: iOS 6+, Android 4.4+, IE10+)

- ES5 JavaScript only, no frameworks, no build step
- touch and mouse events (no pointer events)
- no flexbox or grid: `surface.js` positions everything in `layout()`
- icons drawn with CSS (no emoji or icon fonts)
- the connection lives in `connection.js` so a polling fallback can be added later
