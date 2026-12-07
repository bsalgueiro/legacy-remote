# Web surface

The control page shown on the device. Compatibility rules for v1 (iOS 6+, Android 4.4+, IE10+):

- ES5 JavaScript only, no frameworks, no build step
- touch and mouse events (no pointer events)
- no flexbox or grid; simple positioning
- keep the connection code in its own module so a polling fallback can be added later
