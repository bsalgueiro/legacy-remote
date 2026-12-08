# Web surface

The control page shown on the device, served by the bridge.

| File | Purpose |
|---|---|
| `index.html` | Page shell and home-screen (web app) settings |
| `style.css` | Look and feel |
| `pair.js` | Pairing screen: asks a new device for the code shown in the bridge window |
| `connection.js` | WebSocket connection to the bridge, auto-reconnect, latency ping |
| `surface.js` | Builds the strips and bars, handles touch/mouse, applies updates from Logic |
| `icon.png` | Home-screen icon (drawn in `tools/icon.svg`, rebuilt by `tools/make_icon.sh`) |

## Controls

- **Scrolling**: swipe across the track names or the ridged grip band under them to move through
  the strips (the band lights up while you drag). The blue bar above shows which part you're
  seeing, and ‹ › arrows appear when there are more tracks off-screen. The master stays on the right.
- **Fader scale**: dB marks beside each fader (ticks only on narrow screens). The positions come from
  Logic's own readout (`DB_POINTS` in `surface.js`); marks below -8 dB and above +1 dB are still
  estimates. The scale is drawn once into an image shared by all strips, to stay light on old devices.
- **|◀ (go to beginning)**: moves the playhead to the project start, or to the cycle start when
  Cycle is on (it presses Stop twice, Logic's Mackie mapping). If Logic was playing, it keeps playing.
- **Unused strips are hidden**: strips after your last track in Logic (blank name and value) don't
  show. New tracks appear at once; strips are hidden after staying empty for a second, so they
  don't flicker when Logic briefly clears its display.
- **Faders**: drag anywhere in the lower part of a strip. Movement is relative, so touching
  doesn't make the fader jump. Logic's own fader moves are ignored while your finger is on it.
- **V-Pots** (round knobs): drag up/down to turn; tap to press (e.g. reset pan).
- **Buttons** light up according to Logic; blinking means Logic is waiting (e.g. record arm).
- **Status** (top left): red = no bridge, yellow = bridge but no Logic, green = connected, with round-trip time.

## Trying it without Logic

`python3 tools/demo_logic.py` runs the bridge with a simulated Logic session (no MIDI), at
http://localhost:8799. It doesn't ask for a pairing code unless you add `--pairing`. `python3 tools/screenshots.py` then retakes the screenshots in
`docs/images/` with headless Google Chrome.

## Compatibility rules (v1: iOS 6+, Android 4.4+, IE10+)

- ES5 JavaScript only, no frameworks, no build step
- touch and mouse events (no pointer events)
- no flexbox or grid: `surface.js` positions everything in `layout()`
- icons drawn with CSS (no emoji or icon fonts)
- the connection lives in `connection.js` so a polling fallback can be added later
