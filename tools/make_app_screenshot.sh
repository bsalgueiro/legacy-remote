#!/bin/bash
# Draw the Mac app's window, with example values, to docs/images/mac-app.png.
#
# A special build of the app (macos/main.swift with SCREENSHOT) draws its own window, so this
# needs no screen recording permission and never shows a real pairing code or address.
set -euo pipefail
cd "$(dirname "$0")/.."
chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

xcrun swiftc -swift-version 5 -runtime-compatibility-version none -D SCREENSHOT \
  -target "$(uname -m)-apple-macosx11.0" macos/main.swift -o "$tmp/draw"
version=$(sed -n 's/^__version__ = "\(.*\)"/\1/p' bridge/legacy_remote/__init__.py)
"$tmp/draw" "$PWD/macos/AppIcon.icns" "$tmp/app.png" "$version"
width=$(($(sips -g pixelWidth "$tmp/app.png" | awk '/pixelWidth/ {print $2}') / 2))
height=$(($(sips -g pixelHeight "$tmp/app.png" | awk '/pixelHeight/ {print $2}') / 2))
sed -e "s/APP_IMAGE/app.png/" -e "s/APP_WIDTH/$width/" tools/app_window.html > "$tmp/window.html"
"$chrome" --headless=new --hide-scrollbars --force-device-scale-factor=2 \
  --default-background-color=00000000 --window-size=$((width + 82)),$((height + 115)) \
  --user-data-dir="$tmp/profile" --allow-file-access-from-files \
  --screenshot="$PWD/docs/images/mac-app.png" "file://$tmp/window.html" 2>/dev/null
sips -g pixelWidth -g pixelHeight docs/images/mac-app.png | tail -2
