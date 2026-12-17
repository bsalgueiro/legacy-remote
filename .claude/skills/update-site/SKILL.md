---
name: update-site
description: Put Legacy Remote website changes live. Use when the user says "update site", "push it to the website" or similar after changing docs/index.html, the guide or docs/images. Commits on its own branch from main, fast-forwards main, pushes, merges main into next and confirms the live page changed.
---

# Update the website

The website is GitHub Pages from `docs/` on `main`
(https://bsalgueiro.github.io/legacy-remote/). Every push to `main` publishes it. This is
not a release: no version bump, tag or download.

Only do this when the user has said to update the site for these changes. Each "update site"
covers the changes made since the last one.

## Steps

Website changes are made on their own branch from `main` (for example `website-tempo-picture`),
in its own worktree, never on `main` or `next`.

1. Check what will go out. Only website changes should be in it:

   ```bash
   git fetch origin
   git status -s                                   # on the website branch, all committed
   git diff --stat origin/main...HEAD              # only docs/index.html, docs/images, guide
   git log --oneline origin/main..HEAD
   ```

   If anything else is in it, stop and tell the user: it would go live and into `main` too.
   If `origin/main` has moved on since the branch was made, `git rebase origin/main` first.

2. Commit, then move `main` forward to it and push (fast-forward only, so nothing else goes in):

   ```bash
   git commit -q -m "#<ticket> Website: <what changed, in plain words>

   <co-author line>"
   git push -q origin HEAD:main                    # refused if it isn't a fast-forward
   git fetch -q origin main:main 2>/dev/null || git fetch -q origin  # local main, if not checked out
   ```

   Then merge `main` into `next` where `next` is checked out (`git worktree list`), push `next`,
   merge `next` into `dev` where `dev` is checked out (push `dev` too if it's on GitHub),
   and delete the website branch here and on GitHub.

3. Wait until the live site has the change (usually under a minute). Check a phrase from the new
   text, or a picture's hash:

   ```bash
   for i in $(seq 1 20); do
     curl -s "https://bsalgueiro.github.io/legacy-remote/?x=$RANDOM" | grep -q "<new phrase>" && { echo live; break; }
     sleep 15
   done
   ```

   For a picture, compare `shasum -a 256 docs/images/<name>.png` with the hash of
   `https://bsalgueiro.github.io/legacy-remote/images/<name>.png?x=$RANDOM`.

4. Tell the user it's live (only after step 3 said so), what changed, and to reload the page if
   they still see the old one.
