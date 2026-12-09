# Legacy Remote: setup and user guide

![Legacy Remote on an iPad: channel strips with faders, knobs and buttons, transport at the top](images/ipad-landscape.png)

Legacy Remote turns an old iPad, an Android tablet, a phone or a PC into a wireless controller for
Logic Pro, **right in the device's web browser**. Nothing is installed on the device: you run a
small program, the **bridge**, on your Mac, and the device opens the control page it serves, like
any website.

```
Device (browser)  ⇄  Wi-Fi  ⇄  Bridge on your Mac  ⇄  virtual MIDI  ⇄  Logic Pro
```

Contents:
[What you need](#what-you-need) ·
[1. Get Legacy Remote](#1-get-legacy-remote) ·
[2. Start the bridge](#2-start-the-bridge) ·
[3. Connect Logic](#3-connect-logic) ·
[4. Open it on your device](#4-open-it-on-your-device) ·
[Using it](#using-it) ·
[More than 64 tracks](#more-than-64-tracks) ·
[With another controller](#using-it-alongside-another-controller) ·
[Troubleshooting](#troubleshooting)

## What you need

- **A Mac with Logic Pro.** Tested with Logic Pro 12 and 13; it should work with Logic Pro X (10.x) and
  later.
- **Python 3.7 or later on the Mac.** On macOS 10.15 Catalina and later, macOS offers to install
  it the first time it's needed (it comes with Apple's Command Line Tools). On older macOS, get it
  from [python.org](https://www.python.org/downloads/macos/). Nothing else to install.
- **A device with a web browser**, on the same network as the Mac:

  | Device | Made for |
  |---|---|
  | iPad / iPhone (Safari) | iOS 6 and later (e.g. iPad 2, iPad mini 1) |
  | Android | 4.4 and later |
  | Windows / other PCs | Internet Explorer 10 or any newer browser |

  It works from iOS 6, Android 4.4 and Internet Explorer 10 because those were the first versions
  with standard WebSockets, the live connection the page uses to talk to your Mac. That's why the
  original iPad, which stops at iOS 5, can't run it.

  Tested on a range of tablets and phones, Android included. Tried it on your device?
  [Tell me how it went](https://github.com/bsalgueiro/legacy-remote/discussions/1).

## 1. Get Legacy Remote

On the Mac, **[download Legacy Remote](https://github.com/bsalgueiro/legacy-remote/releases/latest/download/Legacy-Remote.zip)** (a ZIP of about 400 KB).
Double-click it to unzip, and move the **Legacy Remote** folder somewhere you'll keep it, for
example Documents.

Older versions are on the [releases page](https://github.com/bsalgueiro/legacy-remote/releases).
If you use git, you can also clone the project instead:

```bash
git clone https://github.com/bsalgueiro/legacy-remote.git
```

## 2. Start the bridge

1. Open the **Legacy Remote** folder and double-click **`Start Legacy Remote.command`**.

   The first time, macOS blocks it, because it was downloaded from the internet and isn't
   signed by Apple. See [If macOS blocks it](#if-macos-blocks-it) just below. You only need to
   do this once.
2. A Terminal window opens and shows something like:

   ```
   Legacy Remote 0.1.4
   MIDI ports: Legacy Remote, Legacy Remote XT 1, … Legacy Remote XT 7 (64 strips)

   Open one of these addresses on your iPad, tablet or PC:
       http://Your-Mac.local:8765
       http://192.168.1.20:8765

   Pairing code for new devices:  482 913
   ```

   Write down one of the addresses: you'll open it on your device. The **pairing code** is new
   each time the bridge starts. A device only needs it the first time.
3. If macOS asks whether to **allow incoming network connections** for Python, click **Allow**.
   Without this your devices can't reach the bridge.

### If macOS blocks it

The first time you double-click `Start Legacy Remote.command`, macOS says it can't verify that
the file is free from malware. That's because Legacy Remote is a free project that isn't signed
by Apple, not because something is wrong. All of its code is public on GitHub.

**macOS 15 Sequoia and later:**

1. In the first message, click **Done** (not *Move to Bin*).
2. Open **System Settings → Privacy & Security** and scroll down to **Security**. You'll see
   *"Start Legacy Remote.command" was blocked*. Click **Open Anyway** and enter your password.
3. macOS asks once more. Click **Open Anyway**:

   <img src="images/open-anyway.jpg" width="186" alt="macOS dialog with the buttons Move to Bin, Open Anyway and Done">

**Older macOS:** right-click (or Control-click) the file, choose **Open**, then **Open** again.

After that it opens with a normal double-click.

Keep this window open while you work. To stop the bridge, press **Ctrl+C** in it or close the
window.

## 3. Connect Logic

You only do this once.

1. Start the bridge first (step 2), then open Logic Pro.
2. Logic usually finds the bridge by itself: it sees **Legacy Remote** as a *Mackie Control* and
   **Legacy Remote XT 1 … 7** as *Mackie Control Extenders*. If the page's status light turns
   green (step 4), you're done.
3. If it doesn't, set it up by hand:
   1. In Logic, choose **Logic Pro → Control Surfaces → Setup**.
   2. Choose **New → Install**, select **Mackie Designs · Mackie Control**, click **Add**.
      Set its **Output Port** and **Input Port** to **Legacy Remote**.
   3. Do the same with **Mackie Designs · Mackie Control XT** for each extender, setting the ports
      to **Legacy Remote XT 1**, **XT 2** and so on.
   4. In the Setup window, drag the units into order from left to right: Legacy Remote, XT 1,
      XT 2 … XT 7. This order decides which tracks appear on which strips.
4. **Already have a controller, such as a Behringer X-Touch?** Logic may add Legacy Remote to the
   same row in the Setup window. Then the page starts after the hardware's tracks (track 9 and
   on), and in a small project its strips are empty. Drag Legacy Remote and its extenders to a
   row of their own, see [Using it alongside another controller](#using-it-alongside-another-controller).

## 4. Open it on your device

1. Connect the device to the same Wi-Fi as the Mac.
2. Open the browser and type one of the addresses from the bridge window, for example
   `http://192.168.1.20:8765`. If the address ending in `.local` doesn't work (common on Android
   and older devices), use the one with numbers.
3. The first time, the page asks you to **pair this device**: type the pairing code shown in the
   bridge window and tap **Pair**. The device remembers it, also after the bridge or the device
   restarts. You only need the code again if you open a different address (the `.local` one
   instead of the numbers, say), use another browser, or unpair your devices.
4. **Add it to the Home Screen** so it opens full-screen, like an app:
   - **iPad / iPhone:** Share button → **Add to Home Screen**.
   - **Android (Chrome):** menu ⋮ → **Add to Home screen**.

The status light in the top-left corner tells you the connection state:

| Light | Meaning |
|---|---|
| 🔴 Red | The page can't reach the bridge |
| 🟡 Yellow | Connected to the bridge, but Logic isn't talking to it yet |
| 🟢 Green | Everything connected; the number is the round-trip time in milliseconds |

The page reconnects by itself if Wi-Fi drops, the device sleeps or the bridge restarts.

## Using it

### The screen

The screenshot at the top of this guide shows the whole surface:

- **Top bar:** status light, Logic's view display (`PN` in the Volume view, `S1` for the first
  send, `PL` for plug-ins), the bar or time position, and the transport buttons. On narrow screens such as a phone held upright, the
  transport buttons move to a row of their own.
- **Channel strips:** one per Logic track, with the master fader fixed on the right.
- **Bottom bar:** the views (Volume, Sends, Plug-in), then Undo, Save and Marker. On narrow
  screens they take two rows.

On a phone held upright, the transport and bottom buttons get extra rows, and each strip's
REC / SOLO / MUTE / SEL buttons stack in a column so they're easy to hit. Turn the phone sideways
for longer faders.

<p>
  <img src="images/phone-portrait.png" alt="Legacy Remote on a phone held upright" width="240">
  &nbsp;
  <img src="images/ipad-portrait.png" alt="Legacy Remote on an iPad held upright" width="360">
</p>

### Transport

| Button | What it does |
|---|---|
| \|◀ | Go to the beginning: moves the playhead to the project start (or the cycle start when Cycle is on). If Logic was playing, it keeps playing. |
| ◀◀ / ▶▶ | Rewind / fast-forward |
| ■ | Stop |
| ▶ | Play |
| ● | Record |
| Cycle | Cycle (loop) on or off |
| Click | Metronome on or off |
| Low Lat | Low Latency Monitoring Mode on or off (see below) |

Buttons light up to match Logic. A blinking button means Logic is waiting for something, for
example record armed.

**Low Lat** isn't part of Mackie Control, so the bridge switches it in Logic's **Record** menu
for you, and lights the button while it's on (also when you switch it in Logic itself). For this,
macOS has to allow the app running the bridge, usually **Terminal**, to control your Mac. The
first time you tap the button, macOS asks whether "Terminal" may control "System Events" (the
macOS helper the bridge uses to click the menu): choose **Allow**. If nothing happens, open
**System Settings → Privacy & Security → Accessibility**, turn on **Terminal**, and tap the
button again. macOS gives this permission per app: if you start the bridge from another app,
it asks again for that one. It works with Logic set to English.

If the button lights up and then goes dark again, the bridge couldn't click the menu: check the
permissions above.

### Channel strips

Each strip shows, from top to bottom:

- **Track name**, and below it a **value line**. It normally shows the knob's value (the pan
  position); while you touch a fader it shows the level in dB, e.g. `-7,6`.
- **Ridged grip band**: swipe here (or across the names) to scroll through the tracks.
- **Knob (V-Pot)**: drag up or down to turn it; tap it to press (for example, to reset pan to the
  centre). In the Volume view it's the pan; in the Sends view, a send.
- **REC / SOLO / MUTE / SEL**: record arm, solo, mute and select the track.
- **Fader** with a dB scale beside it.

**Moving faders:** put your finger anywhere in the lower part of the strip and drag. Movement is
relative, so touching a fader never makes it jump. While your finger is on a fader, Logic's
automation and other devices don't move it.

A fader that looks **faded out** is one whose position Logic hasn't reported yet. The page won't
move it until Logic sends the position, so your mix can't jump; this normally clears within a
moment.

### Scrolling through tracks

Swipe left or right across the track names or the grip band. The thin blue bar along the top of
the strips shows which part of the mixer you're seeing, and ‹ › arrows appear when there are more
tracks off-screen. Strips after your last track are hidden; new tracks appear as soon as you add
them in Logic.

### Bottom bar

| Button | What it does |
|---|---|
| Volume, Sends, Plug-in | Choose what the strips control. Volume (faders for volume, knobs for pan) is the usual one. [Sends](#sends) shows one send of every track; [Plug-in](#plug-ins) the selected track's plug-ins, the Channel EQ as a graph. |
| Undo / Save / Marker | Undo, save the project, add a marker |

### Sends

A send copies some of a track's sound to a bus, usually to a shared effect such as a reverb on an
Aux track. Tap **Sends**: the faders make way for a bigger knob on each strip, with the send's value
under it, and a bar at the bottom. REC, SOLO, MUTE and SEL stay.

<img src="images/ipad-sends.png" alt="The Sends view: a bigger knob with the send's level on each strip, and the bar to pick the send" width="600">

Like Logic's own Send view, the knobs work on one send at a time:

- **1** to **8** in the bar pick the send. Tracks without that send show nothing (or "--").
- **Level** makes the knobs change how much of each track goes to its bus. The knob's ring and
  the value under it show the level.
- **Destination** makes the knobs choose the bus. A new bus applies when you let go of the knob
  (Logic blinks it until then). To add a send, choose a send number the track doesn't use yet,
  tap **Destination** and turn its knob. Choosing a bus nothing uses yet makes Logic create an Aux
  track for it ("Instantiate"), where you can then add an effect such as a reverb.

### Plug-ins

Tap **Plug-in** to work on the selected track's plug-ins (tap **SEL** on a strip to choose the
track). The faders and knobs make way for a panel; the track names and REC, SOLO, MUTE and SEL
stay.

<img src="images/ipad-plugins.png" alt="The Plug-in view: the selected track's plug-ins as tiles, each with an On/Off switch" width="600">

- The panel lists the track's plug-ins as tiles. Tap one to open it, or tap its **On/Off**
  switch to turn it on or off (bypass it).
- A plug-in's settings show as tiles with their values. **Drag a tile sideways** to change that
  setting; tap it to switch a setting that is on or off. **◀ ▶** show more when they don't all fit.
- **‹ Plug-ins** goes back to the list.

  <img src="images/ipad-plugin-settings.png" alt="A compressor's settings as tiles: drag one sideways to change it" width="600">

- The **Channel EQ** opens as a graph, like Logic's own:
  - **Drag a point** to change that band: left and right for frequency, up and down for gain.
    On the low and high cut, up and down changes Q (the bump at the cutoff), like in Logic.
    Moving a band that is off turns it on.
  - **Tap a point** to select it. The bar below shows its values, with **On/Off**, **Q −** and
    **Q +**, and **Slope** for the low and high cut.
  - **Double-tap a point** to set its gain back to 0 dB (on a cut: Q back to 0.71, no bump).

  <img src="images/ipad-eq.png" alt="The Channel EQ as a graph: drag the points to shape the EQ" width="600">

- Tap **Volume** or **Sends** to go back.

Mackie Control moves settings in small steps, so a setting lands on the step closest to where you
dragged (for example 0.3 dB or a few Hz apart). The page always shows what Logic reports, so it
matches the real plug-in. Logic only sends short names (six characters, such as "Thresh"), and
values may be cut short the same way.

### Several devices at once

You can open the page on more than one device at the same time, for example an iPad for the
faders and a phone for transport. Everything stays in sync. Pair each device once with the code
from the bridge window.

## More than 64 tracks

By default the bridge provides 64 strips (the main unit plus 7 extenders), and the page shows all
of them. For bigger projects, start the bridge with more extenders, up to 15 (128 strips). In
Terminal:

```bash
cd "path/to/Legacy Remote"
./"Start Legacy Remote.command" --extenders 15
```

Then add the extra *Mackie Control XT* units in Logic's Control Surfaces Setup, as in step 3.

Other options (add them the same way):

| Option | Meaning |
|---|---|
| `--port 8765` | Network port for the page (change it if 8765 is taken) |
| `--extenders 7` | Number of extenders, 0–15. Strips = 8 × (1 + extenders). |
| `--name "Legacy Remote"` | Name of the MIDI ports Logic sees |
| `--debug` | Print every message, for troubleshooting |
| `--forget-devices` | Unpair every device: each one needs the pairing code again |
| `--no-auth` | No pairing code: any device on your network can use it (not recommended) |
| `--allow-any-address` | Also accept devices from outside your local network, for example over a VPN |

## Using it alongside another controller

Legacy Remote works next to a hardware controller that also uses Mackie Control, such as a
Behringer X-Touch, a Mackie MCU or an iCON. One thing to set up in Logic: **give Legacy Remote
its own row** in the Control Surfaces Setup window.

In that window, every row is a *group*. Controllers in the same row act as one wide controller:
- They share the tracks: if the hardware is first in the row, it shows tracks 1–8 and Legacy
  Remote continues from track 9. In a small project those strips are empty, so the faders do
  nothing.
- They share the modes: pressing Send or Flip on the hardware also switches the page. The page
  has no Flip button; tapping **Volume** turns Flip off.

To give Legacy Remote its own row:
1. Start the bridge, then choose **Logic Pro → Control Surfaces → Setup**.
2. Drag **Legacy Remote** and its extenders (**XT 1 … XT 7**) to an empty row below the
   hardware controller, keeping them in order from left to right.

Each row then pages through the tracks and switches modes on its own: the hardware and the page
can show the same tracks, or different ones.

If you only want a few strips on the page next to the hardware, start the bridge with fewer
extenders, for example `--extenders 0` for 8 strips (see [More than 64 tracks](#more-than-64-tracks)
for how to add options).

## Troubleshooting

**The strips say *Empty*, or the page says "No tracks on these strips".**
The page is showing tracks past the end of your project. Tap **Show my first tracks** in that
notice, and **Volume** for the usual volume and pan (it also turns Flip off). If you also use a hardware
controller, give Legacy Remote its own row in Logic's Control Surfaces Setup, see
[Using it alongside another controller](#using-it-alongside-another-controller).

**macOS says it can't verify `Start Legacy Remote.command`, or offers to move it to the Bin.**
Don't move it to the Bin. Allow it once in System Settings, see
[If macOS blocks it](#if-macos-blocks-it).

**The page doesn't load on the device.**
- Check the device and the Mac are on the same Wi-Fi network (guest networks often block
  devices from seeing each other).
- Use the address with numbers instead of the `.local` one.
- Check the bridge window is still open.
- In **System Settings → Network → Firewall → Options**, make sure Python is allowed to receive
  incoming connections.

**The page asks for the pairing code again.** That's normal when you open the bridge with another
address or another browser, after clearing the browser's data, or after `--forget-devices`. Type
the code shown in the bridge window right now (it changes each time the bridge starts).

**"Too many wrong codes".** After a few wrong codes, a device has to wait a little before trying
again. After many wrong codes the bridge stops pairing new devices altogether, in case someone is
guessing. Already-paired devices keep working. Restart the bridge to get a new code.

**The status light stays yellow.** The bridge is running but Logic isn't using it. Restart the
bridge, then check Logic's **Control Surfaces → Setup** (step 3) and that the ports are set to
**Legacy Remote** and **Legacy Remote XT …**.

**The strips show the wrong tracks, or tracks appear in a strange order.** In Logic's Control
Surfaces Setup, put the units in order from left to right: Legacy Remote, XT 1, XT 2, and so on.

**Moving things on the device does nothing in Logic, though the page updates from Logic.**
Reload the page. If it still doesn't work, check the Input Port of each unit in Logic's Control
Surfaces Setup is set to the matching Legacy Remote port.

**The buttons play notes on a track instead of working (Play hits a cymbal, Record a drum).**
This can happen after you plug in or unplug a MIDI device, such as an audio interface with a
MIDI input, while Logic is open. Logic shows "Number of MIDI ports changed" on the page, and from
then on it may treat Legacy Remote like a keyboard: Mackie Control buttons are MIDI notes, so
they play on a record-enabled track. Quit and reopen Logic, or in **Logic Pro → Control
Surfaces → Setup** choose the Legacy Remote ports again as the Input and Output ports. To avoid
it, connect your MIDI devices before opening Logic.

**A fader stays faded out.** Logic hasn't reported where it is. Move it once in Logic, or restart
the bridge: when it starts, it asks Logic for the position of every fader.

**The page looks out of date after updating Legacy Remote.** Reload the page. On a Home Screen
app, close it fully and open it again.

**The iPad goes to sleep.** On the iPad, open **Settings → Display & Brightness → Auto-Lock** and
choose **Never** while you work. Plug it into power for long sessions.

## Good to know

- **Is it safe?** Legacy Remote sends nothing over the internet. Only devices you've paired with
  the code from the bridge window can control Logic. The bridge only answers devices on your local
  network, and it refuses web pages from other sites that try to reach it. To unpair every device,
  start it with `--forget-devices`. The connection is plain HTTP, which old tablets need, so it isn't
  encrypted: use it on your home or studio network rather than public Wi-Fi, and close the bridge
  window when you're done.
- The dB marks beside the faders come from Logic's own readout. Marks below -8 dB and above +1 dB
  are close estimates.
- Legacy Remote is a Mackie Control surface, so it should also work with other music programs
  that support Mackie Control. So far it has only been tested with Logic Pro.
- Legacy Remote is an independent open-source project, not affiliated with Apple. Logic Pro and
  Logic Remote are trademarks of Apple Inc.
