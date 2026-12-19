# Legacy Remote: setup and user guide

![Legacy Remote on an iPad: channel strips with faders, knobs and buttons, transport at the top](images/ipad-landscape.png)

Legacy Remote turns an old iPad, an Android tablet, a phone or a PC into a wireless controller for
Logic Pro, **right in the device's web browser**. Nothing is installed on the device: you run a
small app on your Mac, and the device opens the control page it serves, like any website.

```
Device (browser)  ⇄  Wi-Fi  ⇄  Legacy Remote on your Mac  ⇄  virtual MIDI  ⇄  Logic Pro
```

Contents:
[What you need](#what-you-need) ·
[1. Get Legacy Remote](#1-get-legacy-remote) ·
[2. Start Legacy Remote](#2-start-legacy-remote) ·
[3. Connect Logic](#3-connect-logic) ·
[4. Open it on your device](#4-open-it-on-your-device) ·
[Using it](#using-it) ·
[More than 64 tracks](#more-than-64-tracks) ·
[With another controller](#using-it-alongside-another-controller) ·
[Troubleshooting](#troubleshooting)

## What you need

- **A Mac with Logic Pro.** Tested with Logic Pro 12 and 13; it should work with Logic Pro X (10.x) and
  later. The Legacy Remote app needs macOS 11 Big Sur or later; on an older macOS, use the
  [Terminal version](#without-the-app).
- **Python 3.7 or later on the Mac.** On macOS 10.15 Catalina and later, macOS offers to install
  it when you first open Legacy Remote (it comes with Apple's Command Line Tools). On older macOS, get it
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

On the Mac, **[download Legacy Remote](https://github.com/bsalgueiro/legacy-remote/releases/latest/download/Legacy-Remote.zip)** (a ZIP with just the app).
Double-click it to unzip, and drag the **Legacy Remote** app to your **Applications** folder.

There's also a **[full download](https://github.com/bsalgueiro/legacy-remote/releases/latest/download/Legacy-Remote-Full.zip)**, with the app, the version that runs in Terminal
([without the app](#without-the-app)), this guide and the license.

Older versions are on the [releases page](https://github.com/bsalgueiro/legacy-remote/releases).
If you use git, you can also clone the project instead:

```bash
git clone https://github.com/bsalgueiro/legacy-remote.git
```

## 2. Start Legacy Remote

1. Open **Legacy Remote** from your Applications folder.

   The first time, macOS blocks it, because it was downloaded from the internet and isn't
   signed by Apple. See [If macOS blocks it](#if-macos-blocks-it) just below. You only need to
   do this once for each version you download.
2. Its window shows a **QR code** to scan with your device, and the addresses and the **pairing code**
   to type if it can't scan:

   <img src="images/mac-app.png" width="600" alt="The Legacy Remote app on the Mac: a QR code to scan, and two addresses and the pairing code to type">

   Both codes are new each time the app starts. A device only needs one the first time.
3. If macOS asks whether to **allow incoming network connections** for Python, click **Allow**.
   Without this your devices can't reach the Mac.

Keep the app open while you work. You can close its window: it keeps running, with an icon in the
menu bar. To stop it, choose **Quit Legacy Remote** there or press **Cmd+Q**.

### In the app's window

- **Pause Devices** keeps every device from controlling Logic until you click **Resume Devices**. They
  stay paired and keep following Logic, under a "Paused on the Mac" message. It's also in the menu bar
  icon's menu. If you quit while they're paused, they still are when you open the app again.
- **The eye** in the middle hides the QR code, the addresses and the pairing code, for when others can
  see your screen.
- **New Code…** makes a new QR code and pairing code, and disconnects every paired device. They all need the new
  code to come back, so use it if someone has access who shouldn't.
- **Theme on the devices** switches every device between **Grey** and **Dark** at once.
- **Low Latency Mode and Tempo** says whether macOS lets the app use those two
  ([why it asks](#low-latency-mode-and-the-tempo-need-your-permission)). Everything else works without
  it. **Allow…** gives the permission, and **Remove in Settings…** opens the place to take it back.
- **The version** is at the bottom. Once a day the app asks GitHub whether there's a newer one and, if
  so, shows a link beside it: **Download** gets the new app, and **What's New** shows what changed. It
  never installs anything by itself. Turn this off
  with **Legacy Remote → Check Automatically**, or look right away with **Help → Check for Updates…**.
- **Edit → Appearance** switches the app's own window between light, dark and the same as your Mac.
- **Window → Log** shows what the app is doing, useful if something goes wrong.

### If macOS blocks it

The first time you open Legacy Remote, macOS says it can't verify that it's free from malware.
That's because Legacy Remote is a free project that isn't signed by Apple, not because something is
wrong. All of its code is public on GitHub.

**macOS 15 Sequoia and later:**

1. In the first message, click **Done** (not *Move to Bin*).
2. Open **System Settings → Privacy & Security** and scroll down to **Security**. You'll see
   that *Legacy Remote* was blocked. Click **Open Anyway** and enter your password.
3. macOS asks once more. Click **Open Anyway**:

   <img src="images/open-anyway.jpg" width="186" alt="macOS dialog with the buttons Move to Bin, Open Anyway and Done">

**Older macOS:** right-click (or Control-click) the app, choose **Open**, then **Open** again.

After that it opens with a normal double-click.

### Without the app

The [full download](https://github.com/bsalgueiro/legacy-remote/releases/latest/download/Legacy-Remote-Full.zip) also has the version that runs in Terminal, for a macOS older than
11 or if you prefer it. Unzip it and double-click **`Start Legacy Remote.command`** in the **Legacy
Remote** folder. macOS blocks it
the first time in the same way. A Terminal window shows the same addresses and pairing code:

```
Legacy Remote 0.5.2
MIDI ports: Legacy Remote, Legacy Remote XT 1, … Legacy Remote XT 7 (64 strips)

Open one of these addresses on your iPad, tablet or PC:
    http://Your-Mac.local:8765
    http://192.168.1.20:8765

Pairing code for new devices:  482 913

Theme: grey. Type grey or dark and press Enter to change it on every device.
```

To change the theme, type `dark` or `grey` in that window and press Enter. It starts in Grey every
time, unless you start it with `--theme dark`.

Keep that window open while you work. To stop, press **Ctrl+C** in it or close it. Use one or the
other, not both at once.

## 3. Connect Logic

You only do this once.

1. Start Legacy Remote first (step 2), then open Logic Pro.
2. Logic usually finds it by itself: it sees **Legacy Remote** as a *Mackie Control* and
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
2. **Scan the QR code** in the app's window with the device's camera and open the link. That opens the
   page and pairs the device, with nothing to type. It works with the Camera app on iOS 11 and later,
   and with most recent Android cameras. Then go to step 5.
3. **Can't scan it?** Open the browser and type one of the addresses from the app's window, for example
   `http://192.168.1.20:8765`. If the address ending in `.local` doesn't work (common on Android
   and older devices), use the one with numbers.
4. The first time, the page asks you to **pair this device**: type the pairing code shown in the
   app's window and tap **Pair**. The device remembers it, also after the app or the device
   restarts. You only need a code again if you open a different address (the `.local` one
   instead of the numbers, say), use another browser, or unpair your devices.
5. **Add it to the Home Screen** so it opens full-screen, like an app:
   - **iPad / iPhone:** Share button → **Add to Home Screen**.
   - **Android (Chrome):** menu ⋮ → **Add to Home screen**.

   On an iPad or iPhone it may ask for the pairing code once more, the first time you open it from there.

The status light in the top-left corner tells you the connection state:

| Light | Meaning |
|---|---|
| 🔴 Red | The page can't reach Legacy Remote on the Mac |
| 🟡 Yellow | Connected to the Mac, but Logic isn't talking to it yet |
| 🟢 Green | Everything connected; the number is the round-trip time in milliseconds |

The page reconnects by itself if Wi-Fi drops, the device sleeps or Legacy Remote restarts. If the
Mac can't be reached for more than a moment, a **Connection Lost** shade covers the controls, so
nothing you tap gets lost; it goes as soon as the page is back.

## Using it

### The screen

The screenshot at the top of this guide shows the whole surface:

- **Top bar:** status light, Logic's view display (`PN` in the Volume view, `DL` in Sends,
  `PL` for plug-ins), the bar or time position, the tempo, and the transport buttons. On narrow
  screens such as a phone held upright, the transport buttons move to a row of their own.
- **Overview:** a bar over the strips with every track, its meter and its number, to see the whole
  mixer at a glance and [get to any track](#scrolling-through-tracks).
- **Channel strips:** one per Logic track, with the master fader fixed on the right, and above it
  RESET and SOLO [for the mutes and solos](#mute-and-solo-for-every-track).
- **Bottom bar:** the views (Volume, Sends, Plug-ins; the green one is open), then Undo, Save and
  Marker.

On a phone held upright, the transport buttons get a row of their own, and each strip's
MUTE / SOLO / AUTO / REC buttons stack in a column so they're easy to hit. Turn the phone sideways
for longer faders.

<p>
  <img src="images/phone-portrait.png" alt="Legacy Remote on a phone held upright" width="240">
  &nbsp;
  <img src="images/ipad-portrait.png" alt="Legacy Remote on an iPad held upright, in Dark mode, with the tempo keypad open" width="360">
</p>

### Transport

| Button | What it does |
|---|---|
| \|◀ | Go to the beginning: moves the playhead to the project start (or the cycle start when Cycle is on). If Logic was playing, it keeps playing. |
| ◀◀ / ▶▶ | Rewind / fast-forward |
| ■ | Stop |
| ▶ | Play |
| ● | Record |
| Cycle (two arrows in a loop) | Cycle (loop) on or off |
| Metronome | The metronome (click) on or off |
| Low Latency Mode (a gauge) | Low Latency Monitoring Mode on or off. It shows only once macOS allows it ([needs your permission](#low-latency-mode-and-the-tempo-need-your-permission)) |

Buttons light up to match Logic. A blinking button means Logic is waiting for something, for
example record armed.

### Timeline

Tap the bar position in the top bar to open the timeline: a ruler of bars and beats slides open
over the top of the strips, with the playhead as a line in the middle. While the song plays, the
ruler glides along with it.

- **Drag or flick** the ruler to look around; it doesn't move the playhead.
- **Tap a bar** and the playhead goes there. Mackie Control has no "go to bar", so the page turns
  Logic's jog wheel a step at a time until Logic shows that bar; it takes a moment for a far bar.
- Tap the bar position again to close it.

Logic doesn't tell a controller the time signature, so the ruler learns the beats in a bar as the
song goes by. The timeline needs the position in bars and beats: if Logic shows SMPTE time, the
ruler says so, and a tap on its note switches Logic back to bars and beats.

### Tempo

The green number beside the bar position is the project's tempo. Tap it to change it: **+** and
**−** change it by 1 BPM (hold them to keep going), or type a whole number from 5 to 990 and tap
**Set**. Tap anywhere else to close the keypad.

To set the tempo by feel, tap **Tap** in time with the music. From the second tap on, Logic
follows: the tempo is the average of your last five taps, in whole BPM. Stop for more than two
seconds, or close the keypad, and the next tap starts a new count. On a phone held sideways, **Tap**
is the tall key on the right.

<img src="images/ipad-tempo.png" alt="The tempo keypad: digits, plus and minus, Clear, Set and Tap" width="600">

- For decimals, such as 98.5, set the tempo in Logic. The page shows them, and **+** and **−** keep
  them.
- The tempo has to be visible in Logic's control bar. If Logic doesn't show it, neither does the
  page.
- If your project has several tempos, the page tells you and nothing changes: edit them in Logic
  itself, in its Tempo Track or Tempo List.
- While the Mac's screen is off or locked, the page keeps showing the last tempo. You may have to
  wake the Mac to change it.

<a name="low-lat-and-the-tempo-need-your-permission"></a>

### Low Latency Mode and the tempo need your permission

These two aren't part of Mackie Control, so Legacy Remote uses Logic's own menu and control bar, in
the background. **Marker** works the same way (it uses Logic's Navigate menu), so it needs this
permission too. macOS has to allow that:

1. In the app's window, click **Allow…**, then **Open System
   Settings** in the message macOS shows.
2. Turn on **Legacy Remote** in the list. The app's window changes to *Low Latency Mode and
   Tempo: Allowed*.

This lets the app control other apps on your Mac. You can leave it off, and everything else still
works. All three need Logic set to English.

To take the permission back, click **Remove in Settings…** in the app's window and turn **Legacy
Remote** off in the list. The tempo, Marker and **Low Latency Mode** then disappear from your devices,
until you click **Allow…** again.

With the [Terminal version](#without-the-app), the permission goes to **Terminal** instead: turn it on
in **System Settings → Privacy & Security → Accessibility** (if it isn't in the list, add it with
**+**).

### Channel strips

Each strip shows, from top to bottom:

- **Knob (V-Pot)**: drag up or down to turn it; tap it to press. While you hold it, its value
  shows on it. In the Volume view it's the pan: a green ring fills from the centre to the pan.
  Double-tap it to put the pan back in the centre.
- **MUTE / SOLO / AUTO / REC**: mute and solo the track, choose its
  [automation mode](#automation), and arm it to record.
- **Fader**, with the track's meter beside it and the dB scale on the meter's left. The meter's
  colours stay in place: green, yellow near 0 dB and red only at the top. The box over the meter
  holds the loudest peak: a yellow `0` at the top step, and a red `C` only when Logic says the
  track clipped; tap it to clear every track's, as in Logic. While you touch the
  fader, it shows the level in dB, e.g. `-7,6`. On a short fader, such as a phone held sideways,
  the scale names only a few marks.
- **Track name**: tap it to select the track. The selected track's strip is lighter, with its name
  on white.

**Moving faders:** put your finger anywhere between the buttons and the track name and drag. Movement is
relative, so touching a fader never makes it jump. While your finger is on a fader, Logic's
automation and other devices don't move it. **Double-tap a fader** to put it at 0 dB.

A fader that looks **faded out** is one whose position Logic hasn't reported yet. The page won't
move it until Logic sends the position, so your mix can't jump; this normally clears within a
moment.

<a name="mute-and-solo-for-all-the-tracks"></a>

### Mute and solo for every track

The two buttons above the master:

- **RESET** (RST on a phone) is lit while any track is muted. Tap it to unmute them all. It doesn't
  bring the mutes back afterwards.
- **SOLO** is lit while any track is soloed. Tap it to clear every solo, and again to bring the same
  ones back. With none to bring back, it solos the selected track.

While a track is soloed, Logic flashes MUTE on the others: they aren't really muted, and **RESET**
leaves them out. Telling them apart can take a second.

### Automation

**AUTO** on each strip shows the selected track's automation mode, and opens a small menu to choose
another for its track: **Off**, **Read**, **Touch**, **Latch** or **Write**. Choosing one also
selects the track, because Logic sets the mode of the selected track.

**Write** erases automation as the song plays, so the page asks first, with Logic's own warning.
Legacy Remote then closes that warning on the Mac for you, so Logic keeps answering the devices.
It can only do that [with your permission](#low-latency-mode-and-the-tempo-need-your-permission):
without it, Write isn't in the menu.

While automation plays, the faders glide between the positions Logic sends, so they move smoothly.

### Scrolling through tracks

Swipe left or right across the track names. A quick flick carries on for a moment before it
settles.

The overview, the bar over the strips, shows every track: a small meter and its number, with a red
cap on a track that clipped. A track's number is blue while it's muted and yellow while it's
soloed. The tracks off screen are darker: drag or flick the bar to move along, or tap a track to
get there. Strips after your last track are hidden; new tracks appear as soon as you add them in
Logic.

### Bottom bar

| Button | What it does |
|---|---|
| Volume, Sends, Plug-ins | Choose what the strips control. Volume (faders for volume, knobs for pan) is the usual one. [Sends](#sends) shows the selected track's sends; [Plug-ins](#plug-ins) its plug-ins, the Channel EQ as a graph. Legacy Remote starts in Volume. |
| Undo / Save / Marker | Undo, save the project, add a marker. An orange line under Undo or Save means there's something to undo or save. |

### Sends

A send copies some of a track's sound to a bus, usually to a shared effect such as a reverb on an
Aux track. Tap **Sends** to see every send of the selected track (up to 8): a knob for each, with
its level and, under it, the bus it goes to. The knobs look like the pan knobs, with a blue ring
for the level.
Tap another track's name to see its sends.

<img src="images/ipad-sends.png" alt="The Sends view: a knob with a blue ring for each send of the selected track, its level and the bus it goes to, and an empty one to add a send" width="600">

- **Change the level**: drag a knob up or down.
- **Change where a send goes**: tap the bus under its knob and pick another from the list. It has
  the buses that go to a track, with the track's name. **Other Buses** opens the rest, in groups of
  32 (Bus 1–32, Bus 33–64 …); **‹ Back** goes up a level. **No Send** removes the send.
- **Add a send**: tap the empty knob with **+** (or its **No Send**) and pick where it goes. For a new bus, use **Other Buses**: if no
  track receives it yet, Logic may create an aux for it.

It takes Logic a few seconds to get to the bus you pick, because a control surface can only step
through them one by one. Until the title stops saying "changing…", leave Logic's Send view alone.

While Sends is open, Logic uses the control surface's faders for the sends, so every device shows
it, and the strips only have **AUTO** and **REC** (in this view, Logic uses Mute and Solo for the
sends too). Tap **Volume** to get the faders back; your volumes don't change.

Legacy Remote reads the track names from Logic when you open Sends, so after adding an aux or
renaming one, open **Volume** and then **Sends** again (it looks at most every 30 seconds). Logic only
tells about the tracks on the control surface: a bus whose aux isn't there shows its number.

### Plug-ins

Tap **Plug-ins** to work on the selected track's plug-ins (tap a track's name to choose the
track). The faders and knobs make way for a panel; the track names and MUTE, SOLO, AUTO and REC
stay. **Full Screen** (the four corners at the top right) gives the panel the whole width, over the
strips; tap it again to bring them back.

<img src="images/ipad-plugins.png" alt="The Plug-ins view: the selected track's plug-ins as a column of blue slots, like Logic's channel strip" width="600">

- The panel lists the track's plug-ins as a column of slots, like Logic's channel strip: the name,
  the insert's number at the right and a power switch at the left. Tap a name to open the plug-in,
  or tap the switch to turn it on or off (bypass it; a plug-in that is off is grey). A turning ring
  shows while the list loads or a plug-in opens. Select another track and its list shows.
- On a phone held sideways, the strips move to the left and the plug-ins take the right of the
  screen, at full height.
- The **Compressor**, **Noise Gate**, **DeEsser 2**, **Adaptive Limiter** and **Gain** open laid
  out like their windows in Logic, with knobs, buttons and meters (the Noise Gate with its Open and
  Close lights):
  - **Drag a knob** up or down (or sideways) to turn it; tap a button to switch it. On some knobs,
    such as Gain, Balance and the Compressor's Make Up, a **double tap** brings it back to 0.
  - The Compressor's **Circuit Type** buttons switch the circuit; each one shows only the
    controls Logic has for it. Tap its display to switch between the **Meter** and the **Graph**
    (the curve, with the gain reduction over time).
  - Mackie Control doesn't send a plug-in's gain reduction, so the Compressor's, DeEsser 2's and
    the Adaptive Limiter's meters are worked out from the selected track's level and the
    settings: a guide to how hard they work, not a reading.
  - **Controls** (Ctrl on a small screen) shows the same settings one by one, as plain knobs and
    buttons, and **Graph** goes back.
  - On a phone the controls become compact rows, a page at a time.

  <img src="images/ipad-plugin-settings.png" alt="The Compressor laid out like Logic's window: Circuit Type buttons, the gain reduction meter and knobs" width="600">

- Other plug-ins show their settings as the same knobs, with their names and values and the ring
  Logic shows. **Drag a knob** to change that setting; a setting that is on or off is a button to
  tap. **◀ ▶** show more when they don't all fit.
- On a small screen, a plug-in name too long for the top bar scrolls by, and **‹ Plug-ins** shows
  only its arrow.
- The **power button** next to the plug-in's name turns the open plug-in on or off (bypasses it).
- **‹ Plug-ins** goes back to the list.

- The **Channel EQ** opens as a graph, like Logic's own:
  - **Drag a point** to change that band: left and right for frequency, up and down for gain.
    On the low and high cut, up and down changes Q (the bump at the cutoff), like in Logic.
    Moving a band that is off turns it on.
  - **Tap a point** to select it. The bar below shows its values, with **On/Off**, **Q −** and
    **Q +**, and **Slope** for the low and high cut.
  - **Double-tap a point** to set its gain back to 0 dB (on a cut: Q back to 0.71, no bump).
  - The **Gain** slider at the right is the EQ's overall gain: drag it, or double-tap it for 0 dB.
  - **Processing** (on stereo tracks: Stereo, Left, Right, Mid or Side) and **Gain-Q Couple** open
    a list to choose from; **Oversampling** switches on and off.

  <img src="images/ipad-eq.png" alt="The Channel EQ as a graph, with its Gain slider, Processing, Gain-Q Couple and Oversampling: drag the points to shape the EQ" width="600">

- Tap **Volume** or **Sends** to go back.

Mackie Control moves settings in small steps, so a setting lands on the step closest to where you
dragged (for example 0.3 dB or a few Hz apart). The page always shows what Logic reports, so it
matches the real plug-in. Logic only sends short names (six characters, such as "Thresh"), and
values may be cut short the same way.

### Several devices at once

You can open the page on more than one device at the same time, for example an iPad for the
faders and a phone for transport. Everything stays in sync, the open view included: Logic has one
view for all of them, so tapping **Sends** on one device opens it on the others too. Pair each device once with the code
from the app's window.

## More than 64 tracks

By default Legacy Remote provides 64 strips (the main unit plus 7 extenders), and the page shows all
of them. For bigger projects, start it with more extenders, up to 15 (128 strips). Quit the app, then
open it from Terminal:

```bash
open -a "Legacy Remote" --args --extenders 15
```

That applies until you quit it. With the Terminal version:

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
| `--theme dark` | Start with the Dark theme (in the app, use **Theme on the devices**) |
| `--debug` | Show every message (in the app: **Window → Log**), for troubleshooting |
| `--forget-devices` | Unpair every device: each one needs the pairing code again (in the app, use **New Code…**) |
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
1. Start Legacy Remote, then choose **Logic Pro → Control Surfaces → Setup**.
2. Drag **Legacy Remote** and its extenders (**XT 1 … XT 7**) to an empty row below the
   hardware controller, keeping them in order from left to right.

Each row then pages through the tracks and switches modes on its own: the hardware and the page
can show the same tracks, or different ones.

If you only want a few strips on the page next to the hardware, start Legacy Remote with fewer
extenders, for example `--extenders 0` for 8 strips (see [More than 64 tracks](#more-than-64-tracks)
for how to add options).

## Troubleshooting

**The strips say *Empty*, or the page says "No tracks on these strips".**
The page is showing tracks past the end of your project. Tap **Show my first tracks** in that
notice, and **Volume** for the usual volume and pan (it also turns Flip off). If you also use a hardware
controller, give Legacy Remote its own row in Logic's Control Surfaces Setup, see
[Using it alongside another controller](#using-it-alongside-another-controller).

**The page says "No project open in Logic".** Open a project on the Mac, and its tracks appear.

**The page says "Paused on the Mac".** The devices are paused in the app. Click **Resume Devices** in
its window, or in the menu bar icon's menu.

**The camera doesn't recognise the QR code.** The device is probably too old to scan one: the Camera
app on iPads and iPhones needs iOS 11. Type the address and the pairing code instead, see
[Open it on your device](#4-open-it-on-your-device).

**The QR code opens a page that doesn't load.** Try **The page doesn't load on the device** below. If
the Mac has joined another network since, scan the code again: it holds the Mac's address.

**macOS says it can't verify Legacy Remote, or offers to move it to the Bin.**
Don't move it to the Bin. Allow it once in System Settings, see
[If macOS blocks it](#if-macos-blocks-it).

**The page doesn't load on the device.**
- Check the device and the Mac are on the same Wi-Fi network (guest networks often block
  devices from seeing each other).
- Use the address with numbers instead of the `.local` one.
- Check Legacy Remote is still running on the Mac: its icon is in the menu bar.
- In **System Settings → Network → Firewall → Options**, make sure Python is allowed to receive
  incoming connections.

**The page asks for the pairing code again.** That's normal when you open the page with another
address or another browser, after clearing the browser's data, or after **New Code…**. Type the code
shown in the app's window right now, or scan the QR code again (they change each time the app starts).

**"Too many wrong codes".** After a few wrong codes, a device has to wait a little before trying
again. After many wrong codes Legacy Remote stops pairing new devices altogether, in case someone
is guessing. Already-paired devices keep working. Quit the app and open it again to get a new code.

**The status light stays yellow.** Legacy Remote is running but Logic isn't using it. Quit it and
open it again, then check Logic's **Control Surfaces → Setup** (step 3) and that the ports are set to
**Legacy Remote** and **Legacy Remote XT …**.

**The strips show the wrong tracks, or tracks appear in a strange order.** In Logic's Control
Surfaces Setup, put the units in order from left to right: Legacy Remote, XT 1, XT 2, and so on.

**Tracks go blank or their faders drop to 0 after leaving Sends, and sends show "Bus 24" instead of
names.** Logic may have Legacy Remote twice, for example after two copies were open at the same time.
The second set shows empty strips over the first. In **Logic Pro → Control Surfaces → Setup**, each
name (Legacy Remote, XT 1 … XT 7) should be there once. Select the extra ones and press **Delete**,
then quit Legacy Remote and open it again.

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

**A fader stays faded out.** Logic hasn't reported where it is. Move it once in Logic, or quit
Legacy Remote and open it again: when it starts, it asks Logic for the position of every fader.

**"Legacy Remote is already running".** It's open twice, or the Terminal version is running too. Quit
one of them: look for the icon in the menu bar, or a Terminal window.

**There's no tempo, Marker or Low Latency Mode button on the page.** Check that the app's window says *Low
Latency Mode and Tempo: Allowed* ([how](#low-latency-mode-and-the-tempo-need-your-permission)), that Logic is in English,
and that the tempo is showing in Logic's control bar.

**The app keeps asking for the permission although Legacy Remote is on in the list.** The permission
belongs to an older copy. In **System Settings → Privacy & Security → Accessibility**, select Legacy
Remote, remove it with **−**, then click **Allow…** in the app again.

**The page looks out of date after updating Legacy Remote.** Reload the page. On a Home Screen
app, close it fully and open it again.

**The iPad goes to sleep.** On the iPad, open **Settings → Display & Brightness → Auto-Lock** and
choose **Never** while you work. Plug it into power for long sessions.

## Good to know

- **Is it safe?** Legacy Remote sends nothing about you or your projects over the internet.
  Only devices you've paired with a code from the app's window can control Logic. It only answers
  devices on your local network, and it refuses web pages from other sites that try to reach it. To
  unpair every device, click **New Code…** in the app. The connection is plain HTTP, which old tablets need, so it isn't
  encrypted: use it on your home or studio network rather than public Wi-Fi, and quit the app
  when you're done.
- The dB marks beside the faders come from Logic's own readout. Marks below -8 dB and above +1 dB
  are close estimates.
- Legacy Remote is a Mackie Control surface, so it should also work with other music programs
  that support Mackie Control. So far it has only been tested with Logic Pro.
- Legacy Remote is an independent open-source project, not affiliated with Apple. Logic Pro and
  Logic Remote are trademarks of Apple Inc.
