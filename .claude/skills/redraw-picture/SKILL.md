---
name: redraw-picture
description: Redraw a Legacy Remote screenshot in docs/images (iPad or phone, Grey or Dark theme, with a panel such as the tempo keypad open) using the simulated Logic demo, never the real Logic. Use when the user asks to change, retake or update a picture on the website or in the guide.
---

# Redraw a picture

Pictures of the page are taken by `tools/screenshots.py` with headless Google Chrome, from the
demo (`tools/demo_logic.py`), so they never show the user's real project, address or code. The
Mac app's window is drawn by `tools/make_app_screenshot.sh`, and the sharing image by
`tools/make_social_preview.sh`.

## Which picture

`SHOTS` in `tools/screenshots.py` lists each picture: name, size, the taps before the shot
(an open view or panel) and its theme. Find where a picture is used before changing it:

```bash
grep -rn "<name>.png" docs README.md web/README.md macos/README.md
```

If the user wants a picture to look different from now on (another theme, a panel open),
change its row in `SHOTS`, so the next full redraw keeps it. Taps are written as small
scripts in the page (see `SENDS`, `PLUGINS`, `TEMPO`), built from the helpers `tap`,
`button`, `tile` and `key`.

## Steps

1. Keep a copy of the old picture in the scratchpad, to compare and to undo.
2. Make sure ports 8799 (demo) and 9333 (Chrome's DevTools) are free:
   `lsof -iTCP:8799 -iTCP:9333 -sTCP:LISTEN -n -P`.
3. Start the demo in the background, with the picture's theme:

   ```bash
   python3 tools/demo_logic.py --theme dark    # or without --theme for Grey
   ```

4. When `curl -s -o /dev/null localhost:8799` answers, take only the pictures needed:

   ```bash
   python3 tools/screenshots.py --theme dark ipad-portrait
   ```

5. Stop the demo (the background task you started, by its id).
6. Look at the new picture yourself (Read the PNG): the panel is open, nothing is cut off, the
   theme is right, and the size is the same as before (`sips -g pixelWidth -g pixelHeight`).
7. If what the picture shows changed, update its `alt` text where it's used, and its caption if
   the user asks.
8. Tell the user what changed, where the picture appears (website, guide), where the old copy
   is, and that it's not live until the site is updated (`update-site`, only on their word).
