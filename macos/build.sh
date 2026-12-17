#!/bin/bash
# Build dist/Legacy Remote.app (Apple silicon and Intel, macOS 11 or later).
#
# dist/ is the project folder's, also when this runs in a worktree under .claude/worktrees, so
# every build is in one place. DIST=<folder> puts it somewhere else.
#
# macOS ties the Accessibility permission to the signature. Signed with the same certificate,
# a new version keeps it; signed "ad hoc", every build has to be allowed again. So it uses
# CODESIGN_IDENTITY, or the self-signed "Legacy Remote" certificate if this Mac has it.
set -euo pipefail
cd "$(dirname "$0")/.."
DIST=${DIST:-$(cd "$(git rev-parse --git-common-dir)/.." && pwd)/dist}
version=$(sed -n 's/^__version__ = "\(.*\)"/\1/p' bridge/legacy_remote/__init__.py)
tmp=$(mktemp -d)
app="$tmp/Legacy Remote.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/bridge"
# "none": leave out the back-deployment libraries. The app doesn't use what they add, and
# recent Command Line Tools don't have them for Intel.
for arch in arm64 x86_64; do
  xcrun swiftc -O -swift-version 5 -runtime-compatibility-version none -target $arch-apple-macosx11.0 macos/main.swift -o "$tmp/$arch"
done
lipo -create "$tmp/arm64" "$tmp/x86_64" -output "$app/Contents/MacOS/LegacyRemote"
sed "s/VERSION/$version/" macos/Info.plist > "$app/Contents/Info.plist"
cp macos/AppIcon.icns LICENSE "$app/Contents/Resources/"
cp -R bridge/legacy_remote "$app/Contents/Resources/bridge/"
cp -R web "$app/Contents/Resources/"
find "$app" \( -name "__pycache__" -o -name ".DS_Store" \) -prune -exec rm -rf {} +
xattr -cr "$app"
identity=${CODESIGN_IDENTITY:-$(security find-identity -p codesigning | awk '/"Legacy Remote"/ { print $2; exit }')}
[ -n "$identity" ] || echo "No certificate: signing ad hoc"
codesign --force --timestamp=none --sign "${identity:--}" "$app"
codesign --verify --strict "$app"
mkdir -p "$DIST"
rm -rf "$DIST/Legacy Remote.app"
mv "$app" "$DIST/"
rm -rf "$tmp"
echo "Built $DIST/Legacy Remote.app (version $version)"
