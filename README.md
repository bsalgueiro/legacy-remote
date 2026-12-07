# Legacy Remote

**Turn an old iPad, tablet or PC into a wireless mixer for Logic Pro.**

Apple's Logic Remote needs a current version of iPadOS, so older iPads (like the iPad mini 1) and other devices can't use it. Legacy Remote runs in the device's web browser instead: if it has a browser and can join your Wi-Fi, it can be a control surface.

> Status: early development — not usable yet.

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

## Not affiliated with Apple

Legacy Remote is an independent open-source project. Logic Pro and Logic Remote are trademarks of Apple Inc.

## License

[MIT](LICENSE)
