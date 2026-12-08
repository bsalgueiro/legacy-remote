#!/bin/bash
# Render tools/social_preview.html to docs/images/social-preview.png (1280×640),
# the image shown when the webpage or the repo is shared.
set -euo pipefail
cd "$(dirname "$0")/.."
chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
tmp=$(mktemp -d)
"$chrome" --headless=new --hide-scrollbars --force-device-scale-factor=1 \
  --window-size=1280,640 --user-data-dir="$tmp" --allow-file-access-from-files \
  --screenshot="$PWD/docs/images/social-preview.png" "file://$PWD/tools/social_preview.html" 2>/dev/null
rm -rf "$tmp"
sips -g pixelWidth -g pixelHeight docs/images/social-preview.png | tail -2
