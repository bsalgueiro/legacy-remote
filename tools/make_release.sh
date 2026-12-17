#!/bin/bash
# Build the two downloads for a GitHub release:
#
# - dist/Legacy-Remote.zip: just the Mac app. The website, the guide and the app's Download use it.
# - dist/Legacy-Remote-Full.zip: in a "Legacy Remote" folder, the Mac app and the version that
#   runs in Terminal (for a macOS older than 11), with the guide, README and LICENSE. No tests
#   or tools.
#
# Building the app replaces dist/Legacy Remote.app. dist/ is the project folder's, as in
# macos/build.sh (DIST=<folder> to choose another). The file names stay the same for every
# version, so https://github.com/bsalgueiro/legacy-remote/releases/latest/download/<name>
# always points to the newest release.
set -euo pipefail
cd "$(dirname "$0")/.."
export DIST=${DIST:-$(cd "$(git rev-parse --git-common-dir)/.." && pwd)/dist}

version=$(sed -n 's/^__version__ = "\(.*\)"/\1/p' bridge/legacy_remote/__init__.py)
stage=$(mktemp -d)
app="$stage/Legacy Remote"
mkdir -p "$app/bridge" "$app/docs"

./macos/build.sh
cp -R "$DIST/Legacy Remote.app" "$app/"

cp "Start Legacy Remote.command" README.md LICENSE "$app/"
chmod +x "$app/Start Legacy Remote.command"
cp -R bridge/legacy_remote "$app/bridge/"
cp -R web "$app/"
cp docs/guide.md "$app/docs/"
cp -R docs/images "$app/docs/"
find "$app" \( -name "__pycache__" -o -name ".DS_Store" \) -prune -exec rm -rf {} +

mkdir -p "$DIST"
rm -f "$DIST/Legacy-Remote.zip" "$DIST/Legacy-Remote-Full.zip"
(cd "$stage" && zip -qr -X "$DIST/Legacy-Remote-Full.zip" "Legacy Remote")
(cd "$app" && zip -qr -X "$DIST/Legacy-Remote.zip" "Legacy Remote.app")
rm -rf "$stage"
echo "Built $DIST/Legacy-Remote.zip (the app) and $DIST/Legacy-Remote-Full.zip (version $version)"
