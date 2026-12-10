#!/bin/bash
# Build the download for a GitHub release: dist/Legacy-Remote.zip
#
# It holds only what's needed to run Legacy Remote (no tests or tools), in a
# "Legacy Remote" folder: the Mac app, and the version that runs in Terminal.
# Building the app replaces dist/Legacy Remote.app. The file name stays the same for every version, so
# https://github.com/bsalgueiro/legacy-remote/releases/latest/download/Legacy-Remote.zip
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
rm -f dist/Legacy-Remote.zip
(cd "$stage" && zip -qr -X "$OLDPWD/dist/Legacy-Remote.zip" "Legacy Remote")
rm -rf "$stage"
echo "Built dist/Legacy-Remote.zip (version $version)"
