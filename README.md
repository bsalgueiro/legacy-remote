# Legacy Remote

![Legacy Remote on an iPad](docs/images/ipad-landscape.png)

<p>
  <img src="docs/images/ipad-sends.png" alt="The Sends view: a knob for each send of the selected track, with where it goes and its level" width="32%">
  <img src="docs/images/ipad-eq.png" alt="The Channel EQ as a graph" width="32%">
  <img src="docs/images/ipad-plugins.png" alt="The Plug-ins view: the selected track's plug-ins as a column of slots, like Logic's channel strip" width="32%">
</p>

**Turn an old iPad, tablet or PC into a wireless controller for Logic Pro, right in its web browser. Nothing to install on the device.**

Apple's Logic Remote needs a current version of iPadOS, so older iPads (like the iPad mini 1) and other devices can't use it. Legacy Remote is a web page instead: a small app on your Mac serves it, and the device opens it in its browser. If it has a browser and can join your Wi-Fi, it can be a control surface.

## ⬇ Download

**[Download Legacy Remote for Mac](https://github.com/bsalgueiro/legacy-remote/releases/latest/download/Legacy-Remote.zip)** (just the app) · [full download](https://github.com/bsalgueiro/legacy-remote/releases/latest/download/Legacy-Remote-Full.zip) (with the Terminal version and the guide) · [all releases](https://github.com/bsalgueiro/legacy-remote/releases) · [setup guide](docs/guide.md)

**Beta:** [Legacy Remote Beta Features](https://github.com/bsalgueiro/legacy-remote/releases?q=beta&expanded=true) has the new features I'm testing before they go into a release. It runs next to Legacy Remote, so you can keep both. Things may break.

Unzip it, open the **Legacy Remote** app, and scan its QR code with your device, or type the address it shows.

<img src="docs/images/mac-app.png" alt="The Legacy Remote app on the Mac: a QR code to scan, and two addresses and the pairing code to type" width="600">

> Status: early development. Working with Logic Pro on a range of tablets and phones, Android included.

## How it works

```
Old device (browser)  ⇄  Wi-Fi  ⇄  Bridge on your Mac  ⇄  virtual MIDI  ⇄  Logic Pro
```

- **Mac app** (`macos/`): a window and a menu bar icon, with a QR code to scan, or the address and the pairing code to type. It runs the bridge.
- **Bridge** (`bridge/`): the program that serves the control page to your devices and creates a virtual MIDI port.
- **Web surface** (`web/`): a lightweight page that runs on old browsers. Add it to the Home Screen for a full-screen, app-like experience.
- **Logic Pro** sees the bridge as a **Mackie Control** surface.

## Planned for v1

- 64 channel strips by default (up to 128 with `--extenders`): fader, pan, mute, solo, automation mode, record arm, track name (tap it to select the track), meter with a peak box
- Double-tap a fader for 0 dB, or a pan knob to centre it
- Swipe across the track names, at the bottom of the strips, to scroll; master fader always visible
- An overview of every track above the strips, with its meter, Mute and Solo: drag or tap it to get there
- Only strips with a track in Logic are shown: the unused ones at the end are hidden
- Clear every mute, and turn the solos off and back on, with one button each
- Sends view: the selected track's sends, with their levels and the tracks they go to; change where one goes, add or remove one
- Plug-ins view: the selected track's plug-ins like Logic's channel strip, with on/off; the Channel EQ as a graph, and the Compressor, Noise Gate, DeEsser 2, Adaptive Limiter and Gain laid out like their windows in Logic; other plug-ins as knobs and buttons; Full Screen for the open plug-in
- Transport: go to beginning, rewind, fast-forward, stop, play, record, cycle, click, Low Latency Monitoring Mode
- dB scale beside the meters
- Timecode / bar display; tap the bar position for a timeline of bars, and tap a bar to move the playhead there
- The project's tempo: tap it to change it with + and −, type it, or tap it in time with Tap
- Several devices connected at once, kept in sync
- Grey or Dark theme, chosen on the Mac for every device
- Pair a device by scanning a QR code, or by typing a short code
- Pause every device from the Mac, and resume them without pairing again

## Supported devices

| Platform | Made for |
|---|---|
| iPad / iPhone (Safari) | iOS 6 and later |
| Android | 4.4 and later |
| Windows / other PCs | IE10 or any newer browser |

It works from iOS 6, Android 4.4 and Internet Explorer 10 because those were the first versions with standard WebSockets, the live connection between the page and the bridge. That's why the original iPad, which stops at iOS 5, can't run it yet; older devices may be supported later through a fallback connection mode.

Tested on a range of tablets and phones, Android included. Tried it on your device? [Tell me how it went](https://github.com/bsalgueiro/legacy-remote/discussions/1).

**Security:** each new device has to scan the QR code or type the short pairing code in the app's window, once. After that it stays paired. You can make a new code at any time, which disconnects every device. The bridge only accepts devices on your local network, and it refuses pages from other websites. It still uses plain HTTP, though: keep it on your own home or studio network, not on public Wi-Fi.

## Requirements

- A Mac running Logic Pro (tested with Logic Pro 12 and 13; should work with Logic Pro X and later)
- macOS 11 or later for the app; on an older macOS, use the [Terminal version](docs/guide.md#without-the-app)
- The Mac and the controlling device on the same network
- Python 3.7 or later (on macOS 10.15 and later, macOS offers to install it if missing; on older macOS, get it from python.org). Nothing else to install.

## Getting started

The full step-by-step guide, with how to use every control and troubleshooting, is in
**[docs/guide.md](docs/guide.md)**. The short version:

1. **[Download](https://github.com/bsalgueiro/legacy-remote/releases/latest/download/Legacy-Remote.zip) and unzip it**, move the **Legacy Remote** app to Applications and open it. Its window shows a QR code, and the address to open on your device.
   The first time, macOS blocks it because it isn't signed by Apple: click **Done**, then go to **System Settings → Privacy & Security**, click **Open Anyway** and confirm with **Open Anyway** ([details](docs/guide.md#if-macos-blocks-it)).
   If macOS asks whether to allow incoming connections, click **Allow**.
   For Low Latency Mode and the tempo, click **Allow…** in the window too: they use Logic's own controls, which needs your permission ([details](docs/guide.md#low-latency-mode-and-the-tempo-need-your-permission)).
2. **Connect Logic** (once): Logic usually detects the ports by itself: **Legacy Remote** as a Mackie Control
   and **Legacy Remote XT 1–7** as Mackie Control Extenders.
   If not: Logic Pro → Control Surfaces → Setup → New → Install → *Mackie Designs · Mackie Control* (and
   *Mackie Control XT* for each extender) → Add, then set each one's Input and Output ports to the matching port.
   In the Setup window, arrange them left to right: Legacy Remote, XT 1, XT 2, … XT 7.
   Already using a hardware controller (X-Touch, Mackie, iCON…)? Give Legacy Remote its own row in that window, or it starts after the hardware's tracks ([details](docs/guide.md#using-it-alongside-another-controller)).

   Need more than 64 strips? Open the app with `--extenders` (up to 15 = 128 strips), see [the guide](docs/guide.md#more-than-64-tracks).
3. **Scan the QR code** in the app's window with your device. If it can't scan, open the address and type
   the **pairing code** (once per device). Then add it to the Home Screen (Safari: Share → Add to Home Screen) so it opens full-screen like an app.

## Contributing

How it's put together, how to run it from source and try it on the simulated Logic, the checks,
the tickets, and how a change goes from its branch to a release: **[CONTRIBUTING.md](CONTRIBUTING.md)**.

## Not affiliated with Apple

Legacy Remote is an independent open-source project. Logic Pro and Logic Remote are trademarks of Apple Inc.

## License

[MIT](LICENSE)
