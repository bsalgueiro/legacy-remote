# Legacy Remote

A Mac app and a Python bridge that serve a browser-based Mackie Control surface for Logic Pro,
so old iPads, tablets and phones can be used as control surfaces.

- `bridge/legacy_remote/`: the bridge (Python 3, standard library only). Version in `__init__.py`.
- `web/`: the page the devices open (see `web/README.md`).
- `macos/`: the Mac app (`main.swift`, built by `macos/build.sh` into `dist/Legacy Remote.app`).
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
- Don't work or commit on `main`. Fixes, bugs and improvements go on `fixes-and-improvements`;
  each new feature gets its own branch.
- `main` is what's released (and the website). `next` is for testing everything together:
  `fixes-and-improvements` and each feature branch are merged into `next` as they're ready, and
  the demo and the app are tried from there. Don't commit work directly on `next`, and never merge
  `next` into `main`: a release merges into `main` only the branches the user picks.
- Releases are about weekly, with everything collected. Don't suggest a release after each fix.
- Commit, push, merge to `main` and release only when the user asks; each yes covers that one
  action.
- The website goes live on every push to `main`. Website-only changes (`docs/index.html`,
  `docs/images/`) may go to `main` on their own when the user says "update site": use the
  `update-site` skill. This is not a release.
- Two builds, two release processes. The stable **Legacy Remote** is built from `main` by
  `macos/build.sh` / `tools/make_release.sh` and released as `vX.Y.Z` (the `release` skill).
  **Legacy Remote Beta Features** is built from `next` by `tools/make_beta.sh` (which runs
  `macos/build.sh --beta` in a temporary worktree) into `dist/Legacy Remote Beta Features.app`,
  and published only when the user asks, as a GitHub pre-release `beta-N`, never "Latest" (the
  `beta-release` skill). It has its own bundle id, settings and Accessibility entry, port 8766,
  MIDI port names and paired devices, so both apps can run at once; Logic needs a second control
  surface setup for it. Its build number N is `next`'s commit count. It never replaces
  `dist/Legacy Remote.app` and never bumps `__version__`. Everything that makes the beta
  distinct (its identifiers, amber BETA icon, the page's Beta stamp, `make_beta.sh`, this note)
  lives on the `beta-builds` branch, which is merged only into `next` and never into `main`:
  never include it in a release, and never cherry-pick it onto a branch headed for `main`.

### Docs and pictures
- Don't update the guide, READMEs, protocol or pictures after each change; wait until the user
  says the work is done and asks. Keep track of which docs are out of date.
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
- Commit messages: a short plain-English summary ("Website: show the tempo keypad on the
  sideways phone"), then the co-author line Claude Code asks for.
- Release commits are titled "Version X.Y.Z: <what's new>".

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
- `beta-release`: build Legacy Remote Beta Features from `next`, and publish it as a pre-release.
- `run-demo`: run the simulated Logic to try the page without the real Logic.
