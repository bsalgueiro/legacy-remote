# Contributing to Legacy Remote

How Legacy Remote is put together, how I run and test it, and how a change goes from an idea
to a release. For using it, see the [setup and user guide](docs/guide.md).

Contents:
[What's where](#whats-where) ·
[Running it from source](#running-it-from-source) ·
[The rules that come first](#the-rules-that-come-first) ·
[Checks](#checks) ·
[Tickets and commits](#tickets-and-commits) ·
[Branches: from a change to a release](#branches-from-a-change-to-a-release) ·
[The beta](#the-beta) ·
[The board](#the-board) ·
[Tools](#tools) ·
[Working with Claude Code](#working-with-claude-code)

## What's where

```
Device (browser)  ⇄  Wi-Fi  ⇄  bridge on the Mac  ⇄  virtual MIDI (Mackie Control)  ⇄  Logic Pro
```

| Folder | What it is | More |
|---|---|---|
| `bridge/` | The bridge: Python 3, standard library only. It makes the MIDI ports, serves the page and passes messages between the devices and Logic. Its version is in `legacy_remote/__init__.py`. | [bridge/README.md](bridge/README.md) |
| `web/` | The page the devices open: plain ES5 JavaScript, HTML and CSS, no build step. | [web/README.md](web/README.md) |
| `macos/` | The Mac app (`main.swift`), a window and a menu bar icon around the bridge. | [macos/README.md](macos/README.md) |
| `docs/` | The website (GitHub Pages, from `main`), the guide, the protocol. | [docs/README.md](docs/README.md) |
| `tools/` | The demo, the pictures, the release and the JavaScript tests. | [Tools](#tools) |

The messages between the page and the bridge are described in [docs/protocol.md](docs/protocol.md).

## Running it from source

**The demo.** It runs the real bridge with a simulated Logic session, so I can try the page
without Logic, MIDI or even a Mac:

```bash
python3 tools/demo_logic.py              # then open http://localhost:8799
```

It has options for the theme (`--theme dark`), pairing (`--pairing`), a track that clips
(`--clip`), a slow plug-in (`--reverb 3`) and more: `python3 tools/demo_logic.py --help`.
Its playhead, jog wheel and position display behave like Logic's as I measured them, so the
timeline can be tried there too.

**The bridge alone**, with the real Logic:

```bash
cd bridge
python3 -m legacy_remote                 # --debug prints what the pages send and Logic answers
```

**The Mac app:**

```bash
macos/build.sh                           # builds dist/Legacy Remote.app
open "dist/Legacy Remote.app"
```

The app always goes to the project folder's `dist/`, also when I build in a worktree (as Claude
Code does, under `.claude/worktrees/`), so every build is in one place: the app from `dev`, the
beta and the release downloads. `DIST=<folder>` puts it somewhere else.

`build.sh` signs the app with the self-signed "Legacy Remote" certificate if the Mac has it, so
macOS keeps the Accessibility permission from one build to the next. The certificate is never in
the repository.

## The rules that come first

The whole point is reviving old devices, so the page must keep working on **iOS 6, Android 4.4
and IE10**:

- `web/` is ES5 only: no `let`, `const`, arrow functions, template strings, classes, promises
  or `fetch`.
- CSS without custom properties (variables), flexbox or grid.
- Storage and networking have fallbacks (cookies and localStorage, each in `try`/`catch`: private
  browsing on iOS 6 throws on localStorage).
- When a feature or a security measure could lock out an old device, I choose the more
  compatible design.

The name is **Legacy Remote**. "Logic" is never part of a product, feature, port or window name
(it's Apple's trademark); Logic Pro is only mentioned in descriptions.

## Checks

Before I say a change works:

```bash
cd bridge && python3 -m unittest discover -t . -s tests
```

`-t .` is needed, or some tests can't import. I run them with `/usr/bin/python3` too, the
Python the app may use.

```bash
node tools/test_display.js && node tools/test_pair.js && node tools/test_tempo.js
```

For anything in `web/`, I check the diff has no ES6 or flexbox, and try the page on the demo at a
phone size (320×480) and tablet sizes. Then on real old devices, from `dev` (below).

## Tickets and commits

Every change has a ticket: an issue on the
[project board](#the-board). If there isn't one for what you want to do, open one first.

A commit message starts with its ticket's number on the board, so GitHub links the two, then a
short summary in plain English, starting with the part of the app it's about ("Website:",
"Strips:", "Plug-ins:"):

```
#57 Strips: pan knobs with a ring filled from the centre
```

A commit for several tickets starts with each one: `#42 #45 Strips: …`. Git treats a line
starting with `#` as a comment when it opens an editor for the message, so I give the message
with `git commit -m`, or use `--cleanup=whitespace`. Release commits are titled
`Version X.Y.Z: <what's new>` and list their tickets in the body: `Tickets: #42, #45, #51`.

## Branches: from a change to a release

```
feature/<name>  ──▶  dev  ──▶  next  ──▶  beta build  ──▶  main
 one change         tried     tested     tried by         released,
                    on the    on the     testers          and the
                    devices   devices                     website
```

The arrows show the order a change is tried in, not the direction of the merges: `dev` is never
merged into `next`, and the beta build is never merged into `main`. A feature branch is merged
into `dev` and later into `next`, the beta is built from `next`, and `next` is merged into `main`.

| Branch | What's in it |
|---|---|
| `feature/<name>` | One fix or feature, made from `next`. Lowercase words with hyphens: `feature/tempo-keypad`. |
| `dev` | `next` plus what's being tried. The app I run and the devices I test with use it. |
| `next` | Changes that work on the devices, waiting for the next release. The beta is built from it. |
| `main` | What's released, and the website. |

1. **Start** a branch from `next` for each fix or feature. Nothing is committed on `dev`, `next`
   or `main` directly.
2. **Try it:** merge the branch into `dev`, build the app from `dev`, and try it on the demo and on
   the devices. If something's wrong, I fix it on the same branch and merge it into `dev` again.
3. **Once it works,** merge **the feature branch** (not `dev`) into `next`. `dev` is never merged
   into `next` or `main`: it may hold changes still being tried, or ones that didn't work out.
4. **Release** about weekly, with everything collected: `next` is merged into `main`, tagged and
   published.

Keeping `dev` tidy:

- When `next` moves on (a change goes in, or `main` is merged back after a release), `next` is
  merged into `dev`, so `dev` always has everything `next` has.
- `dev` collects failed tries and fixes on fixes over time. Since nothing is merged from it, it
  can be started again from `next` whenever it gets messy (after a release, say), merging back in
  the branches still being tried.
- A branch is deleted once it's in `next`, not when it's in `dev`.

**A fix that can't wait** is made from `main` and goes to `main` on its own, then `main` is
merged into `next` and `next` into `dev`.

**Website-only changes** (`docs/index.html`, `docs/images/`) go on their own branch from `main`,
because the website goes live on every push to `main`. They go straight to `main` when they're
ready (this isn't a release), then `main` is merged into `next`.

## The beta

**Legacy Remote Beta Features** is a second app for trying new things before a release. It runs
next to Legacy Remote (port 8766, its own identifiers, a BETA icon and stamp), so testers can keep
both. Everything that makes it different lives only on the `beta-builds` branch: a beta is built
from `next` with `beta-builds` merged into a temporary copy, and published as a pre-release
(`beta-N`). `beta-builds` is never merged into `dev`, `next` or `main`.

## The board

Each fix and feature is an issue on the
[Legacy Remote project board](https://github.com/users/bsalgueiro/projects/1):

| Column | Meaning |
|---|---|
| Ideas | Kept for later |
| To Do | Planned, with a size: my guess at the effort |
| In Progress | Being worked on, on its branch |
| On dev | Merged into `dev`, being tried on the devices |
| In next | Merged into `next`, not in a beta yet |
| In Beta | In a published beta, waiting for the release |
| Released | In the latest release |

The label **Docs Out of Date** marks changes the guide, a README, the protocol or a picture
hasn't caught up with yet. I update the docs when a piece of work is done, not after each change.
The label **Website** marks website-only work.

## Tools

| Tool | What it does |
|---|---|
| `tools/demo_logic.py` | The simulated Logic session, on port 8799 |
| `tools/screenshots.py` | Takes the pictures in `docs/images/` from the demo, with headless Google Chrome |
| `tools/make_app_screenshot.sh` | Draws the Mac app's window (`docs/images/mac-app.png`), with example values |
| `tools/make_social_preview.sh` | Makes the image shown when the website is shared |
| `tools/make_icon.sh` | Renders `tools/icon.svg` into the home-screen and website icons |
| `tools/make_promo.py` | Records a short clip of the page, with the touches shown |
| `tools/make_release.sh` | Builds the two downloads of a release |
| `tools/test_display.js`, `test_pair.js`, `test_tempo.js` | The JavaScript tests |
| `Start Legacy Remote.command` | Starts the bridge from Finder, without the app |

## Working with Claude Code

I build Legacy Remote with Claude Code. [CLAUDE.md](CLAUDE.md) holds the project's rules for
it: the ones above, and how it treats Logic and the Mac (it tries changes on the demo, and never
changes a Logic project, permissions or sign-ins without asking). It also has skills for the jobs
that come back often, in `.claude/skills/`:

| Skill | For |
|---|---|
| `run-demo` | Trying the page on the demo |
| `redraw-picture` | Redrawing a picture in `docs/images/` |
| `track-task` | Creating and moving cards on the board |
| `update-site` | Putting website changes live |
| `release` | Building and publishing a version |
