# Legacy Remote.app

A small native app around the bridge: it shows a QR code, the addresses and the pairing code, can pause the devices, stays in the
menu bar, and lets macOS give its permissions to Legacy Remote alone instead of Terminal.

- `main.swift`: the whole app. It runs `python3 -m legacy_remote --app` from its Resources and
  talks to it in JSON lines (see `bridge/legacy_remote/app_link.py`). It needs Python 3, like
  the `.command` file. When the app quits or crashes, the bridge stops too.
- `build.sh`: builds `dist/Legacy Remote.app` (in the project folder's `dist/`, also from a
  worktree) for Apple silicon and Intel (Command Line Tools
  are enough).
- `make_icon.sh`: rebuilds `AppIcon.icns` from `tools/icon.svg`.

The app isn't signed by Apple. macOS ties the Accessibility permission to the signature, so
`build.sh` signs with the self-signed "Legacy Remote" certificate if this Mac has it, or with the one
in `CODESIGN_IDENTITY`: new builds then keep the permission. Without a certificate it signs "ad hoc",
and every new build has to be allowed again.

What's in the window is described in the [guide](../docs/guide.md#in-the-apps-window). The picture
of it there is drawn by `tools/make_app_screenshot.sh`: a build of `main.swift` with `SCREENSHOT`
set, which fills in example values and never starts the bridge.

The command-line options work here too:

```
open "dist/Legacy Remote.app" --args --extenders 15
```
