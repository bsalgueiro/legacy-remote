# Legacy Remote

![Legacy Remote on an iPad](docs/images/ipad-landscape.png)

<p>
  <img src="docs/images/ipad-plugins.png" alt="The Plug-in view: the selected track's plug-ins as tiles with On/Off switches" width="32%">
  <img src="docs/images/ipad-eq.png" alt="The Channel EQ as a graph" width="32%">
  <img src="docs/images/ipad-sends.png" alt="The Sends view" width="32%">
</p>

**Turn an old iPad, tablet or PC into a wireless controller for Logic Pro, right in its web browser. Nothing to install on the device.**

Apple's Logic Remote needs a current version of iPadOS, so older iPads (like the iPad mini 1) and other devices can't use it. Legacy Remote is a web page instead: a small program on your Mac serves it, and the device opens it in its browser. If it has a browser and can join your Wi-Fi, it can be a control surface.

## ⬇ Download

**[Download Legacy Remote for Mac](https://github.com/bsalgueiro/legacy-remote/releases/latest/download/Legacy-Remote.zip)** (ZIP, about 400 KB) · [all releases](https://github.com/bsalgueiro/legacy-remote/releases) · [setup guide](docs/guide.md)

Unzip it, double-click **Start Legacy Remote.command**, and open the address it shows on your device.

> Status: early development. Working with Logic Pro on a range of tablets and phones, Android included.

## How it works

```
Old device (browser)  ⇄  Wi-Fi  ⇄  Bridge on your Mac  ⇄  virtual MIDI  ⇄  Logic Pro
```

- **Bridge** (`bridge/`): a small program on the Mac that serves the control page to your devices and creates a virtual MIDI port.
- **Web surface** (`web/`): a lightweight page that runs on old browsers. Add it to the Home Screen for a full-screen, app-like experience.
- **Logic Pro** sees the bridge as a **Mackie Control** surface, so it works in both directions: faders, buttons and track names stay in sync.

## Planned for v1

- 64 channel strips by default (up to 128 with `--extenders`): fader, pan, mute, solo, record arm, select, track name, meter
- Swipe across the track names to scroll through the strips; master fader always visible
- Only strips with a track in Logic are shown: the unused ones at the end are hidden
- Volume, Sends and Plug-in views: the selected track's plug-ins as touch tiles, with on/off, and the Channel EQ as a graph
- Transport: go to beginning, rewind, fast-forward, stop, play, record, cycle, click, Low Latency Monitoring Mode
- dB scale beside the faders
- Timecode / bar display
- Several devices connected at once, kept in sync

## Supported devices

| Platform | Made for |
|---|---|
| iPad / iPhone (Safari) | iOS 6 and later |
| Android | 4.4 and later |
| Windows / other PCs | IE10 or any newer browser |

It works from iOS 6, Android 4.4 and Internet Explorer 10 because those were the first versions with standard WebSockets, the live connection between the page and the bridge. That's why the original iPad, which stops at iOS 5, can't run it yet; older devices may be supported later through a fallback connection mode.

Tested on a range of tablets and phones, Android included. Tried it on your device? [Tell me how it went](https://github.com/bsalgueiro/legacy-remote/discussions/1).

**Security:** each new device has to type a short pairing code, shown in the bridge window, once. After that it stays paired. The bridge only accepts devices on your local network, and it refuses pages from other websites. It still uses plain HTTP, though: keep it on your own home or studio network, not on public Wi-Fi.

## Requirements

- A Mac running Logic Pro (tested with Logic Pro 12 and 13; should work with Logic Pro X and later)
- The Mac and the controlling device on the same network
- Python 3.7 or later (on macOS 10.15 and later, macOS offers to install it if missing; on older macOS, get it from python.org). Nothing else to install.

## Getting started

The full step-by-step guide, with how to use every control and troubleshooting, is in
**[docs/guide.md](docs/guide.md)**. The short version:

1. **[Download](https://github.com/bsalgueiro/legacy-remote/releases/latest/download/Legacy-Remote.zip) and unzip it**, then **start the bridge:** double-click `Start Legacy Remote.command`. The window shows the address to open on your device.
   The first time, macOS blocks it because it isn't signed by Apple: click **Done**, then go to **System Settings → Privacy & Security**, click **Open Anyway** and confirm with **Open Anyway** ([details](docs/guide.md#if-macos-blocks-it)).
   If macOS asks whether to allow incoming connections, click **Allow**.
2. **Connect Logic** (once): Logic usually detects the ports by itself: **Legacy Remote** as a Mackie Control
   and **Legacy Remote XT 1–7** as Mackie Control Extenders.
   If not: Logic Pro → Control Surfaces → Setup → New → Install → *Mackie Designs · Mackie Control* (and
   *Mackie Control XT* for each extender) → Add, then set each one's Input and Output ports to the matching port.
   In the Setup window, arrange them left to right: Legacy Remote, XT 1, XT 2, … XT 7.
   Already using a hardware controller (X-Touch, Mackie, iCON…)? Give Legacy Remote its own row in that window, or it starts after the hardware's tracks ([details](docs/guide.md#using-it-alongside-another-controller)).

   Need more than 64 strips? Start the bridge from Terminal with `--extenders` (up to 15 = 128 strips), see [bridge/README.md](bridge/README.md).
3. **Open the address on your device**, type the **pairing code** from the bridge window (once per device),
   and add it to the Home Screen (Safari: Share → Add to Home Screen) so it opens full-screen like an app.

## Not affiliated with Apple

Legacy Remote is an independent open-source project. Logic Pro and Logic Remote are trademarks of Apple Inc.

## License

[MIT](LICENSE)
