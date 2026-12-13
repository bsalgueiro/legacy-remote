#!/bin/bash
# Render tools/icon.svg to web/icon.png (home-screen icon) and docs/images/icon.png
# (webpage), 180×180, with headless Google Chrome.
set -euo pipefail
cd "$(dirname "$0")/.."
chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
tmp=$(mktemp -d)
cat > "$tmp/page.html" <<HTML
<!DOCTYPE html><html><body style="margin:0;background:#474747">
<img src="file://$PWD/tools/icon.svg" width="180" height="180" style="display:block">
</body></html>
HTML
"$chrome" --headless=new --hide-scrollbars --force-device-scale-factor=1 \
  --window-size=180,180 --user-data-dir="$tmp/profile" --allow-file-access-from-files \
  --screenshot="$PWD/web/icon.png" "file://$tmp/page.html" 2>/dev/null
rm -rf "$tmp"
cp web/icon.png docs/images/icon.png
sips -g pixelWidth -g pixelHeight web/icon.png | tail -2
