---
name: beta-release
description: Build Legacy Remote Beta Features (next with the beta-builds branch merged in) and, when asked, publish it as a GitHub pre-release (tag beta-N), apart from the stable release. Use when the user asks for a beta, a build of next, or a pre-release. Not for stable releases (that's the release skill). Works only from a beta-builds checkout.
---

# Beta Features build and pre-release

Legacy Remote Beta Features is the testing app: `next`, with the `beta-builds` branch merged in at
build time. It sits next to the stable Legacy Remote: its own bundle id
(io.github.bsalgueiro.legacy-remote.beta), settings and Accessibility entry, port 8766, MIDI ports
named "Legacy Remote Beta Features" (Logic needs its own control surface setup for them) and its
own paired devices, an amber BETA icon, a BETA pill in its window, β in the menu bar, and a Beta
stamp on the page.

**`beta-builds` never goes into `next` or `main`** (the user's rule): a release merges `next` into
`main`, so the beta would reach it. Never merge or cherry-pick from `beta-builds`. This skill and
`tools/make_beta.sh` exist only on `beta-builds`: work from a worktree of it.

A pre-release never becomes "Latest", so the website's download and the stable app's update check
don't see it. Only the beta app checks the `beta-N` tags.

## Build only (to try it on this Mac)

```bash
tools/make_beta.sh            # the local next branch, with beta-builds merged in
```

It merges and builds in a temporary worktree (no checkout is switched) and writes
`dist/Legacy Remote Beta Features.app` and `dist/Legacy-Remote-Beta-Features.zip` in the project
folder's `dist/` (the main checkout's, also when run from a worktree): use that path below.
`dist/Legacy Remote.app` is never touched. If it says beta-builds doesn't merge cleanly, merge
`next` into `beta-builds` (on beta-builds, never the other way), fix the conflicts, run the checks,
and try again.

The user can copy the app to /Applications next to Legacy Remote. The first time, macOS asks for its
Accessibility permission separately (the user does that, never Claude). Later builds signed with the
same "Legacy Remote" certificate keep it.

## Publish a pre-release (only when the user asks)

1. **Pushed.** `git fetch origin`; publish only what's on `origin/next`. Pushing `next` and
   `beta-builds` is the user's call; push `beta-builds` too, so the beta's source is on GitHub.
2. **Checks** on the merged source, in a temporary worktree (`git worktree add --detach
   <scratch>/beta origin/next`, then `git merge --no-edit beta-builds` there; remove it after):

   ```bash
   (cd bridge && python3 -m unittest discover -t . -s tests)
   (cd bridge && /usr/bin/python3 -m unittest discover -t . -s tests)
   node tools/test_display.js && node tools/test_pair.js && node tools/test_tempo.js
   ```

3. **Build:** `tools/make_beta.sh origin/next`. Note the build number N and `BETA_COMMIT` it
   prints: the merge that was built, on no branch. Check the signature:
   `codesign -dvv "dist/Legacy Remote Beta Features.app"` shows Authority=Legacy Remote and the
   identifier io.github.bsalgueiro.legacy-remote.beta.
4. **Notes** in the scratchpad: what's new since the last beta
   (`git log --oneline <last beta-N tag>..origin/next --no-merges`). Plain words, first person. Say
   it's for testing, that it runs next to the stable app on port 8766, and that Logic needs a
   second control surface setup for its MIDI ports.
5. **Publish**, tagged at the merge that was built:

   ```bash
   git tag beta-N <BETA_COMMIT> && git push origin beta-N
   gh release create beta-N dist/Legacy-Remote-Beta-Features.zip --verify-tag --prerelease \
     --latest=false --title "Legacy Remote Beta Features (Build N)" --notes-file <notes>
   ```

6. **Confirm:** `gh release view beta-N --json isPrerelease,isDraft` (pre-release, not a draft),
   `gh release view --json tagName` still names the stable `vX.Y.Z` as latest, and the download's
   sha256 matches `dist/Legacy-Remote-Beta-Features.zip`.
7. **Board:** move every card in In next whose change is in this beta to **In Beta** (the
   `track-task` skill has the ids; In Beta is `e6b9b4cc`). A card's change is in it when its
   branch, or the merge of its branch into `next`, is an ancestor of `BETA_COMMIT`
   (`git merge-base --is-ancestor <commit> <BETA_COMMIT>`). A card merged into `next` after the
   build stays in In next. This needs no extra ask.

   ```bash
   gh project item-list 1 --owner bsalgueiro --limit 300 --format json \
     --jq '.items[] | select(.status=="In next") | "\(.id)\t#\(.content.number)\t\(.title)"'
   gh project item-edit --project-id PVT_kwHOAAuM-84AbLTG --id <item id> \
     --field-id PVTSSF_lAHOAAuM-84AbLTGzgReaOA --single-select-option-id e6b9b4cc
   ```

8. Tell the user it's out, with the link, and which cards moved to In Beta.

Never bump `__version__` for a beta: the beta shows the stable version it's based on plus its build
number.
