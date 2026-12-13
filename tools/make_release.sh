#!/bin/bash
# Build the two downloads for a GitHub release:
#
# - dist/Legacy-Remote.zip: just the Mac app. The website, the guide and the app's Download use it.
# - dist/Legacy-Remote-Full.zip: in a "Legacy Remote" folder, the Mac app and the version that
#   runs in Terminal (for a macOS older than 11), with the guide, README and LICENSE. No tests
#   or tools.
#
# Building the app replaces dist/Legacy Remote.app. The file names stay the same for every
# version, so https://github.com/bsalgueiro/legacy-remote/releases/latest/download/<name>
# always points to the newest release.
set -euo pipefail
cd "$(dirname "$0")/.."

version=$(sed -n 's/^__version__ = "\(.*\)"/\1/p' bridge/legacy_remote/__init__.py)
stage=$(mktemp -d)
app="$stage/Legacy Remote"
mkdir -p "$app/bridge" "$app/docs"

./macos/build.sh
cp -R "dist/Legacy Remote.app" "$app/"

cp "Start Legacy Remote.command" README.md LICENSE "$app/"
chmod +x "$app/Start Legacy Remote.command"
cp -R bridge/legacy_remote "$app/bridge/"
cp -R web "$app/"
cp docs/guide.md "$app/docs/"
cp -R docs/images "$app/docs/"
find "$app" \( -name "__pycache__" -o -name ".DS_Store" \) -prune -exec rm -rf {} +

mkdir -p dist
rm -f dist/Legacy-Remote.zip dist/Legacy-Remote-Full.zip
(cd "$stage" && zip -qr -X "$OLDPWD/dist/Legacy-Remote-Full.zip" "Legacy Remote")
(cd "$app" && zip -qr -X "$OLDPWD/dist/Legacy-Remote.zip" "Legacy Remote.app")
rm -rf "$stage"
echo "Built dist/Legacy-Remote.zip (the app) and dist/Legacy-Remote-Full.zip (version $version)"
