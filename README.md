# Legacy Remote

**Turn an old iPad, tablet or PC into a wireless mixer for Logic Pro.**

Apple's Logic Remote needs a current version of iPadOS, so older iPads (like the iPad mini 1) and other devices can't use it. Legacy Remote runs in the device's web browser instead: if it has a browser and can join your Wi-Fi, it can be a control surface.

> Status: early development — first working version, not yet tested on real old devices.

## How it works

```
Old device (browser)  ⇄  Wi-Fi  ⇄  Bridge on your Mac  ⇄  virtual MIDI  ⇄  Logic Pro
```

- **Bridge** (`bridge/`): a small program on the Mac that serves the control page to your devices and creates a virtual MIDI port.
- **Web surface** (`web/`): a lightweight page that runs on old browsers. Add it to the Home Screen for a full-screen, app-like experience.
- **Logic Pro** sees the bridge as a **Mackie Control** surface, so it works in both directions: faders, buttons and track names stay in sync.

## Planned for v1

- 8 channel strips: fader, pan, mute, solo, record arm, select, track name
- Bank / channel navigation
- Transport: play, stop, record, rewind, fast-forward, cycle, click
- Timecode / bar display
- Several devices connected at once, kept in sync

## Supported devices (v1 target)

| Platform | Minimum |
|---|---|
| iPad / iPhone (Safari) | iOS 6 |
| Android | 4.4 |
| Windows / other PCs | IE10 or any newer browser |

Even older devices (iPad 1, iOS 5 and earlier) may be supported later through a fallback connection mode.

## Requirements

- A Mac running Logic Pro
- The Mac and the controlling device on the same network
- Python 3 (comes with macOS; if missing, macOS offers to install it). Nothing else to install.

## Getting started

1. **Start the bridge:** double-click `Start Legacy Remote.command`. The window shows the address to open on your device.
   The first time, macOS may ask whether to allow incoming connections: click **Allow**.
2. **Connect Logic** (once): Logic usually detects the **Legacy Remote** port as a Mackie Control by itself.
   If not: Logic Pro → Control Surfaces → Setup → New → Install → *Mackie Designs · Mackie Control* → Add,
   then set its Input and Output ports to **Legacy Remote**.
3. **Open the address on your device** and add it to the Home Screen
   (Safari: Share → Add to Home Screen) so it opens full-screen like an app.

## Not affiliated with Apple

Legacy Remote is an independent open-source project. Logic Pro and Logic Remote are trademarks of Apple Inc.

## License

[MIT](LICENSE)
