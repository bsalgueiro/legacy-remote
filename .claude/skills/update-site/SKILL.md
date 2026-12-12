---
name: update-site
description: Put Legacy Remote website changes live. Use when the user says "update site", "push it to the website" or similar after changing docs/index.html, the guide or docs/images. Commits on fixes-and-improvements, fast-forwards main, pushes both and confirms the live page changed.
---

# Update the website

The website is GitHub Pages from `docs/` on `main`
(https://bsalgueiro.github.io/legacy-remote/). Every push to `main` publishes it. This is
not a release: no version bump, tag or download.

Only do this when the user has said to update the site for these changes. Each "update site"
covers the changes made since the last one.

## Steps

1. Check what will go out. Only website changes should be in it:

   ```bash
   git branch --show-current   # should be fixes-and-improvements
   git status -s
   git diff --stat
   ```

   If other code changes are uncommitted, or `fixes-and-improvements` has commits that aren't
   on `main` yet and aren't website changes, stop and tell the user: a fast-forward would
   publish them too (`git log --oneline main..fixes-and-improvements`).

2. Commit, fast-forward `main`, push both branches and come back:

   ```bash
   git add <the changed docs files>
   git commit -q -m "Website: <what changed, in plain words>

   <co-author line>"
   git checkout -q main && git merge -q --ff-only fixes-and-improvements \
     && git push -q origin main fixes-and-improvements
   git checkout -q fixes-and-improvements
   git rev-parse main origin/main HEAD    # all three the same
   ```

   Run `git checkout -q fixes-and-improvements` even if a step fails, so work never continues
   on `main`.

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
