---
name: run-demo
description: Run the Legacy Remote page against a simulated Logic session (tools/demo_logic.py) to try a change in the browser without the real Logic or MIDI. Use to check web/ changes, small screens, pairing or the themes.
---

# Run the demo

The demo runs the real bridge with a simulated Logic session on port 8799. Nothing touches
the user's Logic or the running app (port 8765, which needs pairing: never go around it).

```bash
python3 tools/demo_logic.py              # then open http://localhost:8799
python3 tools/demo_logic.py --theme dark
python3 tools/demo_logic.py --pairing    # asks for a pairing code, as the real app does
python3 tools/demo_logic.py --full       # a track on every strip
python3 tools/demo_logic.py --no-tracks  # strips past the last track
python3 tools/demo_logic.py --eq         # start in the simulated Channel EQ
python3 tools/demo_logic.py --multiple-tempos
python3 tools/demo_logic.py --reverb 3   # a plug-in that takes 3 s to open
```

Run it in the background and stop it by its task id when done.

## Checking a change

- Open it in the browser pane and try it at a phone size (320×480 and 390×844) and tablet sizes
  (768×1024, 1024×768), upright and sideways.
- Read the console for errors.
- The page must keep working on iOS 6, Android 4.4 and IE10: check the diff for ES6 (`let`,
  `const`, `=>`, template strings, classes, promises, `fetch`) and CSS variables, flexbox or grid.
  Headless Chrome can't prove old-browser support, so say what was and wasn't checked.
- Reset any viewport size you set when finished.
