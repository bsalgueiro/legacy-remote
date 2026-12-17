# Legacy Remote

A Mac app and a Python bridge that serve a browser-based Mackie Control surface for Logic Pro,
so old iPads, tablets and phones can be used as control surfaces.

- `bridge/legacy_remote/`: the bridge (Python 3, standard library only). Version in `__init__.py`.
- `web/`: the page the devices open (see `web/README.md`).
- `macos/`: the Mac app (`main.swift`, built by `macos/build.sh` into `dist/Legacy Remote.app`).
  `dist/` is always the project folder's, also when building in a worktree: start the app from
  there.
- `docs/`: the website (GitHub Pages from `main`), the guide and the protocol.
- `tools/`: the demo (simulated Logic), screenshots, release and JS tests.

## Rules

### Compatibility comes first
The whole point is reviving old devices. Never add anything that could break the page on
iOS 6, Android 4.4 or IE10.
- `web/` is ES5 only: no `let`/`const`, arrow functions, template strings, classes, promises or
  `fetch` in the page.
- CSS: no custom properties (variables), flexbox or grid.
- Storage and networking need fallbacks (cookie and localStorage, each in try/catch; iOS 6
  private mode throws on localStorage).
- If a feature or a security measure could lock out an old device, choose the more compatible
  design and explain the trade-off.

### Naming
- The name stays **Legacy Remote**. Never put "Logic" in a product, feature, port or window name
  (Apple trademark). Mention Logic Pro only in descriptions.
- Capitalise UI labels in Title Case where they name a feature or state, as in the app:
  "Low Latency Mode and Tempo: Allowed", "Pause Devices".

### Branches and releases
The flow is `feature/<name>` → `dev` → `next` → `main` (written up for people in
`CONTRIBUTING.md`; keep the two in step).
- Every fix and every feature gets its own branch, made from `next` (or from `main` for a fix
  that can't wait). Don't work or commit directly on `main`, `next` or `dev`.
- Feature branches are named `feature/<name>`, in lowercase words with hyphens
  (`feature/tempo-keypad`).
- `dev` is for trying changes: merge the branch into `dev`, and build and run the app (and the
  demo, for the user to try) from `dev`. Changes go into `next` only once they're tested on `dev`
  (the user says it works): then merge **the feature branch** into `next`, never `dev` itself.
  `dev` is never merged into `next` or `main`.
- When `next` moves on (a branch goes in, `main` is merged back), merge `next` into `dev`. `dev`
  can be started again from `next` when it gets messy (after a release, say), merging back the
  branches still being tried; ask before resetting it.
- `next` is tested work waiting for the release; the beta is built from it. `main` is what's
  released (and the website). A release merges `next` into `main`. Delete a branch once it's in
  `next` (or `main`), not when it's only in `dev`.
- Legacy Remote Beta Features, the testing app, is never in `next` or `main`. Everything that
  makes it distinct (identifiers, port 8766, BETA icon and stamp, `tools/make_beta.sh`, the
  `beta-release` skill) lives only on the `beta-builds` branch, which builds `next` with itself
  merged in a temporary copy. Never merge `beta-builds` into `dev`, `next` or `main`, and never
  cherry-pick from it. Before merging `next` into `main`, check it doesn't contain `beta-builds`.
- Releases are about weekly, with everything collected. Don't suggest a release after each fix.
- Commit, push, merge to `main` and release only when the user asks; each yes covers that one
  action.
- The website goes live on every push to `main`. Website-only changes (`docs/index.html`,
  `docs/images/`) go on their own branch from `main` and may go to `main` on their own when the
  user says "update site" (then `main` is merged into `next`, and `next` into `dev`): use the
  `update-site` skill. This is not a release.

### Tasks
Every fix and feature is tracked on the GitHub project board **Legacy Remote**
(https://github.com/users/bsalgueiro/projects/1). Use the `track-task` skill.
- When work starts, find or create its issue and move it to In Progress. The branch is named
  after it, and the issue body names the branch.
- When its branch is merged into `dev` to be tried, move it to On dev. When it's merged into
  `next`, move it to In next. When a beta is published with it, move it to In Beta. At a
  release, set its Release field, close it and move it to Released.
- Released shows only the latest release: at each release, archive the cards already there
  first, so old ones leave the board (archived, not deleted).
- When a change leaves the guide, a README, the protocol or a picture behind, add the label
  "Docs Out of Date". This label is the list of which docs are out of date.
- Website-only work gets the label "Website" and goes to Released once it's live.
- Ideas the user wants kept for later go in Ideas, only when they ask.

### Docs and pictures
- Don't update the guide, READMEs, protocol or pictures after each change; wait until the user
  says the work is done and asks. Keep track of which docs are out of date (the "Docs Out of
  Date" label).
- When the user gives website text, use their wording as given (fix only obvious typos, and say
  so). Put each sentence on its own line when they wrote them on separate lines.
- When text changes the meaning of a picture's content (theme, open panel), also update the
  picture's `alt` text and mention it.
- The website shows a "Beta" stamp until 1.0 is on the App Store. Don't remove it earlier.
- Docs are written in the first person ("I"), in plain words.

### Logic, the running app and the user's Mac
- Don't change the user's Logic project or settings, or test with the real Logic, without asking.
  Use the demo (`tools/demo_logic.py`) instead.
- The running app (port 8765) needs pairing: don't go around it.
- macOS permissions (Accessibility, Open Anyway), passwords and sign-ins are the user's: explain
  the steps, never do them.
- Never put the signing certificate or its backup in the repo.
- Stop only the processes you started.

### Commits
- Commit messages start with the ticket's identifier on the board (its issue number), then a
  short plain-English summary ("#42 Website: show the tempo keypad on the sideways phone"), then
  the co-author line Claude Code asks for. A commit for several tickets starts with each:
  "#42 #45 Strips: …". Always commit with `-m` (or `--cleanup=whitespace` when amending or
  rebasing): in an editor git strips lines starting with `#` as comments.
- Every commit names its ticket. If there's none for the work, ask the user which one it is, or
  whether to open one, before committing.
- Release commits are titled "Version X.Y.Z: <what's new>" and list the tickets they include in
  the body ("Tickets: #42, #45, #51").

## Checks

Run these before saying code works:

```bash
cd bridge && python3 -m unittest discover -t . -s tests
```

(`-t .` is needed: without it test_pairing and test_robustness fail to import.) Also run them with
`/usr/bin/python3`, the Python the app may use.

```bash
node tools/test_display.js && node tools/test_pair.js && node tools/test_tempo.js
```

For anything in `web/`, check there's no ES6 or flexbox in the diff, and try the page on the demo
in the browser at a small size (320×480) as well as tablet sizes.

## Skills

- `update-site`: put website changes live (commit, fast-forward `main`, push, confirm live).
- `redraw-picture`: redraw a picture in `docs/images/` with the demo (theme, open panel).
- `release`: build and publish a new version.
- `run-demo`: run the simulated Logic to try the page without the real Logic.
- `track-task`: create and move tickets on the project board.
