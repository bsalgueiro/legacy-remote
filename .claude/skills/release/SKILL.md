---
name: release
description: Build and publish a new Legacy Remote version (version bump, docs, Mac app picture, signed ZIP, tag, GitHub release with notes). Use only when the user asks to release.
---

# Release a new version

Releases are about weekly, with everything collected. Only start when the user asks to
release, and confirm which branches go in. The download URL never changes:
https://github.com/bsalgueiro/legacy-remote/releases/latest/download/Legacy-Remote.zip

## Steps

1. **What's in it.** `git log --oneline $(git describe --tags --abbrev=0)..` on each branch to
   include. Merge feature branches and `fixes-and-improvements` into `main` (as the user asked),
   never `next` itself: it may hold features that aren't going out yet.
   Pick the version: a new feature raises the middle number (0.4.0), fixes only the last (0.4.1).
2. **Docs.** This is when docs catch up: guide, README.md, docs/index.html, docs/protocol.md,
   web/README.md, macos/README.md. Keep the "Beta" stamp until 1.0 is on the App Store.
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
6. **Build.** `tools/make_release.sh` builds `dist/Legacy-Remote.zip`. Check it's signed
   "Legacy Remote" (identifier io.github.bsalgueiro.legacy-remote, x86_64 and arm64):
   unzip it in the scratchpad and run `codesign -dv` and `lipo -archs` on the app.
7. **Commit and tag** on `main`: commit "Version X.Y.Z: <what's new>", `git tag vX.Y.Z`,
   push `main` and the tag, then bring `fixes-and-improvements` level with `main` and merge
   `main` into `next`.
8. **Notes.** Write them in the scratchpad, in the style of the last release
   (`gh release view --json body -q .body`): the download paragraph, then **New**, **Fixed**,
   **Updating** (quit the old version first; reload the page on each device), and the closing
   "Tried it on your device?" link. Plain words, first person.
9. **Publish:**

   ```bash
   gh release create vX.Y.Z dist/Legacy-Remote.zip --title "Legacy Remote X.Y.Z" --notes-file <notes>
   ```

10. **Confirm:** `gh release view vX.Y.Z` is Latest and not a draft; the public download's
    sha256 matches `dist/Legacy-Remote.zip`; the live site shows the new docs and picture.
11. Tell the user it's out, with the release link, and that the app needs quitting and
    reopening (and devices reloading) to run the new version.
