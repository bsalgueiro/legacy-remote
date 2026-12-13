---
name: beta-release
description: Build Legacy Remote Beta Features from the next branch and, when asked, publish it as a GitHub pre-release (tag beta-N), apart from the stable release. Use when the user asks for a beta, a build of next, or a pre-release. Not for stable releases (that's the release skill).
---

# Beta Features build and pre-release

Legacy Remote Beta Features is the testing app, built from `next`. It sits next to the stable
Legacy Remote: its own bundle id (io.github.bsalgueiro.legacy-remote.beta), settings and
Accessibility entry, port 8766, MIDI ports named "Legacy Remote Beta Features" (Logic needs its own
control surface setup for them) and its own paired devices. Its build number is the commit count of
`next`. Stable builds and releases (`tools/make_release.sh`, the `release` skill, from `main`) never
include it. A pre-release never becomes "Latest", so the website's download and the stable app's
update check don't see it. Only the beta app checks the `beta-N` tags.

## Build only (to try it on this Mac)

```bash
tools/make_beta.sh            # the local next branch
```

It builds in a temporary worktree (the checkout isn't switched) and writes
`dist/Legacy Remote Beta Features.app` and `dist/Legacy-Remote-Beta-Features.zip`.
`dist/Legacy Remote.app` is never touched. If it says the branch can't build the beta yet, the
`beta-builds` branch hasn't been merged into `next`: ask before merging it.

The user can copy the app to /Applications next to Legacy Remote. The first time, macOS asks for its
Accessibility permission separately (the user does that, never Claude). Later builds signed with the
same "Legacy Remote" certificate keep it.

## Publish a pre-release (only when the user asks)

1. **Pushed.** `git fetch origin` and check `next` is pushed (`git status` on it, or compare
   `git rev-parse next origin/next`). Publish only what's on `origin/next`. Pushing is the user's call.
2. **Checks** on `origin/next`, in a temporary worktree (`git worktree add --detach <scratch>/next
   origin/next`; remove it after):

   ```bash
   (cd bridge && python3 -m unittest discover -t . -s tests)
   (cd bridge && /usr/bin/python3 -m unittest discover -t . -s tests)
   node tools/test_display.js && node tools/test_pair.js && node tools/test_tempo.js
   ```

3. **Build:** `tools/make_beta.sh origin/next`. Note the build number N and the commit it prints.
   Check the signature: `codesign -dvv "dist/Legacy Remote Beta Features.app"` shows
   Authority=Legacy Remote and the identifier io.github.bsalgueiro.legacy-remote.beta.
4. **Notes** in the scratchpad: what's new since the last beta
   (`git log --oneline <last beta-N tag>..origin/next --no-merges`, or since `main` for the first).
   Plain words, first person. Say it's for testing, that it runs next to the stable app on port
   8766, and that Logic needs a second control surface setup for its MIDI ports.
5. **Publish**, tagged at that exact commit:

   ```bash
   gh release create beta-N dist/Legacy-Remote-Beta-Features.zip --target <commit> --prerelease \
     --latest=false --title "Legacy Remote Beta Features (Build N)" --notes-file <notes>
   ```

6. **Confirm:** `gh release view beta-N --json isPrerelease,isDraft` (pre-release, not a draft),
   and `gh release view --json tagName` still names the stable `vX.Y.Z` as latest.
7. Tell the user it's out, with the link.

Everything that makes the beta distinct lives on the `beta-builds` branch, which goes only into
`next`, never into `main` (the user's rule). Never merge `next` or `beta-builds` into `main`, and
never bump `__version__` for a beta: the beta shows the stable
version it's based on plus its build number.
