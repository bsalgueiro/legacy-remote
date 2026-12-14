#!/bin/bash
# Render tools/icon.svg to macos/AppIcon.icns, with the margin and round corners of
# Mac icons, using headless Google Chrome. With --beta: tools/icon-beta.svg to
# macos/AppIconBeta.icns, the icon of Legacy Remote Beta Features.
set -euo pipefail
cd "$(dirname "$0")/.."
svg=icon.svg; icns=AppIcon.icns
[ "${1:-}" = "--beta" ] && { svg=icon-beta.svg; icns=AppIconBeta.icns; }
chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
tmp=$(mktemp -d)
cat > "$tmp/page.html" <<HTML
<!DOCTYPE html><html><body style="margin:0;background:transparent">
<img src="file://$PWD/tools/$svg" style="display:block;margin:100px;width:824px;height:824px;border-radius:185px">
</body></html>
HTML
"$chrome" --headless=new --hide-scrollbars --force-device-scale-factor=1 --default-background-color=00000000 \
  --window-size=1024,1024 --user-data-dir="$tmp/profile" --allow-file-access-from-files \
  --screenshot="$tmp/icon.png" "file://$tmp/page.html" 2>/dev/null
mkdir "$tmp/AppIcon.iconset"
for size in 16 32 128 256 512; do
  sips -z $size $size "$tmp/icon.png" --out "$tmp/AppIcon.iconset/icon_${size}x${size}.png" >/dev/null
  sips -z $((size * 2)) $((size * 2)) "$tmp/icon.png" --out "$tmp/AppIcon.iconset/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$tmp/AppIcon.iconset" -o "macos/$icns"
rm -rf "$tmp"
echo "Built macos/$icns"
