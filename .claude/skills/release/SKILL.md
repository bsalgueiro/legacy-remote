---
name: release
description: Build and publish a new Legacy Remote version (version bump, docs, Mac app picture, signed ZIP, tag, GitHub release with notes). Use only when the user asks to release.
---

# Release a new version

Releases are about weekly, with everything collected. Only start when the user asks to
release. Every release has two downloads, and their URLs never change:
- https://github.com/bsalgueiro/legacy-remote/releases/latest/download/Legacy-Remote.zip: just the
  Mac app (the website's button, the guide and the app's Download use it);
- https://github.com/bsalgueiro/legacy-remote/releases/latest/download/Legacy-Remote-Full.zip: the
  app, the Terminal version (macOS older than 11), the guide, README and LICENSE.

GitHub also lists its own "Source code" files on every release; they can't be removed.

## Steps

1. **What's in it.** A release is `next`. `git fetch origin`, then
   `git log --oneline --no-merges main..origin/next`, and check with the user that everything in
   it should go out; anything that shouldn't is reverted on its own branch, merged into `next`
   first. Make sure the beta isn't in it: `git merge-base --is-ancestor beta-builds origin/next`
   must fail (no output, exit 1), and `git grep -n "LegacyRemoteBeta\|icon-beta" origin/next -- ':!.claude'`
   must find nothing. Then merge `origin/next` into `main` (as the user asked).
   Pick the version: a new feature raises the middle number (0.4.0), fixes only the last (0.4.1).
   Write down the release's tickets now, from the board (see `track-task`): every card in
   **In Beta** and **In next**, plus any website card still in In Progress that is already live.
   Each should match work in the log; tell the user about any that don't, and about work in the
   log with no card. This list, not the open issues, is what goes in "Tickets:" (step 7), the
   notes (step 8) and the board (step 10). Ideas, To Do and In Progress cards are not in it.
2. **Docs.** This is when docs catch up: guide, README.md, docs/index.html, docs/protocol.md,
   web/README.md, macos/README.md. Issues labelled "Docs Out of Date" say what's behind; remove
   the label once they're caught up. Keep the "Beta" stamp until 1.0 is on the App Store.
3. **Version.** Set `__version__` in `bridge/legacy_remote/__init__.py`.
4. **Pictures.** Redraw the Mac app window after the version bump, so it shows the new version:
   `tools/make_app_screenshot.sh`. Redraw page pictures only if the page changed (see
   `redraw-picture`).
5. **Checks** (all must pass):

   ```bash
   (cd bridge && python3 -m unittest discover -t . -s tests)
   (cd bridge && /usr/bin/python3 -m unittest discover -t . -s tests)
   node tools/test_display.js && node tools/test_pair.js && node tools/test_tempo.js
   ```

   Also check doc links, and that the web diff since the last tag has no ES6 or flexbox.
6. **Build.** `tools/make_release.sh` builds `dist/Legacy-Remote.zip` (the app alone) and
   `dist/Legacy-Remote-Full.zip`, in the project folder's `dist/` (also when run from a worktree:
   use that path below). Unzip both in the scratchpad: the first holds only
   `Legacy Remote.app`, the second a `Legacy Remote` folder with the app and
   `Start Legacy Remote.command`. Check each app is signed "Legacy Remote" (identifier
   io.github.bsalgueiro.legacy-remote, x86_64 and arm64): `codesign -dvv`, `codesign --verify
   --deep --strict` and `lipo -archs`.
7. **Commit and tag** on `main`: commit "Version X.Y.Z: <what's new>" with
   "Tickets: #…" (the list from step 1) in the body, `git tag vX.Y.Z`,
   push `main` and the tag, then merge `main` into `next` and push `next`, so `next` has the
   version bump, and merge `next` into `dev`. Delete the branches that went out
   (`git branch --merged main`), here and on GitHub, but never `main`, `next`, `dev` or
   `beta-builds`. `dev` is never part of a release: only `next` goes into `main`.
8. **Notes.** Write them in the scratchpad, in the style of the last release
   (`gh release view --json body -q .body`): the download paragraph (the app, then the full
   download for the Terminal version), then **New**, **Fixed**,
   **Updating** (quit the old version first; reload the page on each device), and the closing
   "Tried it on your device?" link. Plain words, first person.
9. **Publish:**

   ```bash
   gh release create vX.Y.Z dist/Legacy-Remote.zip dist/Legacy-Remote-Full.zip \
     --title "Legacy Remote X.Y.Z" --notes-file <notes>
   ```

10. **Board.** Not optional: the release isn't done until this is. Archive the cards already in
    Released (the previous release), then for each ticket from step 1: set Release to X.Y.Z (not
    for website cards), close its issue and move it to Released (`track-task`, "At a release").
    Then list the board again: In Beta and In next must be empty (except work merged into `next`
    after the release started).
11. **Confirm:** `gh release view vX.Y.Z` is Latest and not a draft; both public downloads' sha256
    match `dist/Legacy-Remote.zip` and `dist/Legacy-Remote-Full.zip`; the live site shows the new
    docs and picture.
12. Only after steps 10 and 11, tell the user it's out, with the release link, and that the app needs quitting and
    reopening (and devices reloading) to run the new version.
