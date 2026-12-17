---
name: track-task
description: Create and move Legacy Remote tickets on the GitHub project board (issue per fix or feature, Status from Ideas through On dev, In next and In Beta to Released, Release field, Docs Out of Date and Website labels). Use when starting a fix or feature, when its branch is merged into next (after it was tested on dev), at a release, when the user asks to note an idea, or to see what's open.
---

# Track a task on the board

The board is the GitHub project **Legacy Remote**: https://github.com/users/bsalgueiro/projects/1,
linked to `bsalgueiro/legacy-remote`. Each fix or feature is one issue on it. `gh` needs the
`project` scope (`gh auth status` lists it). If it's missing, the user runs
`gh auth refresh -s project` themselves (it signs in on GitHub).

## IDs

```bash
P=PVT_kwHOAAuM-84AbLTG                  # the project
STATUS=PVTSSF_lAHOAAuM-84AbLTGzgReaOA   # Status field
RELEASE=PVTF_lAHOAAuM-84AbLTGzhttssQ    # Release field (text, e.g. 0.5.3)
```

Status options:

| Column      | Option id  | When                                             |
|-------------|------------|--------------------------------------------------|
| Ideas       | `f470fbcb` | The user mentions something for later            |
| To Do       | `87896000` | Decided, not started                             |
| In Progress | `2931156b` | Work started on its branch                       |
| On dev      | `ae334ff4` | The branch is merged into `dev`, being tried     |
| In next     | `d06eb126` | The branch is merged into `next`, not in a beta  |
| In Beta     | `e6b9b4cc` | In a published beta, waiting for the release     |
| Released    | `93133c46` | In `main` and out in a release (or live on site) |

If an id stops working, look them up again:
`gh project field-list 1 --owner bsalgueiro --format json`.

## Start a fix or feature

1. Look for an existing issue first (`gh issue list --search "<words>"`), so there's no
   duplicate. If there is one, use it and move it to In Progress.
2. Otherwise create it. The title is in the style of a commit message ("Strips: the master
   fader keeps its size in every view"). Every commit for it starts with its number: "#N Strips: …". The body names the branch, then says what it does in
   plain words:

   ```bash
   url=$(gh issue create --title "<Area>: <what>" --body "Branch: \`feature/<name>\`.

   <what it does, in plain words>")
   id=$(gh project item-add 1 --owner bsalgueiro --url "$url" --format json --jq .id)
   gh project item-edit --project-id $P --id $id --field-id $STATUS --single-select-option-id 2931156b
   ```

3. Add a label if one fits: `--label "Website"` for website-only work (it goes live with
   `update-site`, not a release).

## Move a card

Find the item id of issue N, then set its column:

```bash
id=$(gh project item-list 1 --owner bsalgueiro --limit 200 --format json \
  --jq ".items[] | select(.content.number==N) | .id")
gh project item-edit --project-id $P --id $id --field-id $STATUS --single-select-option-id <option id>
```

- Merged into `dev` to be tried: **On dev**.
- Merged into `next` (once it works on `dev`): **In next**.
- A beta is published from `next`: every card in In next goes to **In Beta**.
- Its change leaves the guide, a README, the protocol or a picture behind: add the label
  `gh issue edit N --add-label "Docs Out of Date"`. Remove it when the docs catch up.

## At a release

First clear the previous release off the board: archive every card in Released (the last
release's cards and website cards that went live since). Archived cards leave the board but
aren't deleted: they're under the project's "Archived items" and come back with `--undo`, and
their issues stay closed in the repo.

```bash
gh project item-list 1 --owner bsalgueiro --limit 200 --format json \
  --jq '.items[] | select(.status=="Released") | .id' |
while read id; do gh project item-archive 1 --owner bsalgueiro --id "$id"; done
```

Then, for each card in In Beta or In next that went out: set Release, close the issue, then move it to
Released (in that order, so closing doesn't change its column):

```bash
gh project item-edit --project-id $P --id $id --field-id $RELEASE --text X.Y.Z
gh issue close N --reason completed
gh project item-edit --project-id $P --id $id --field-id $STATUS --single-select-option-id 93133c46
```

The cards in In Beta and In next are also the list for the release notes, and their numbers
go in the release commit ("Tickets: #…"). Website-only cards go to
Released when `update-site` has put them live (no Release value).

So Released only ever shows the latest release (and website work live since): older cards are
archived. To find one later: `gh issue list --state closed --search "<words>"`, or the
project's Archived items.

## What's open

```bash
gh project item-list 1 --owner bsalgueiro --limit 200 --format json \
  --jq '.items[] | "\(.status // "-")\t#\(.content.number)\t\(.title)"'
```

## Rules

- One issue per branch. Don't create issues for questions, one-off checks or docs-only work
  done as part of a release.
- Ideas go on the board only when the user asks to note them.
- Creating issues, moving cards and archiving Released cards at a release is part of doing the
  work and needs no extra ask. Deleting
  issues or changing the board's fields and columns does.
