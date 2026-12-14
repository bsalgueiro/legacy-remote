#!/bin/bash
# Build dist/Legacy Remote.app (Apple silicon and Intel, macOS 11 or later).
#
#   macos/build.sh          the stable app, from whatever is checked out (releases: main)
#   macos/build.sh --beta   dist/Legacy Remote Beta Features.app, for testing the next branch
#                           (see tools/make_beta.sh; this option exists only on beta-builds).
#                           It has its own bundle id, so its own settings and Accessibility
#                           entry, and its bridge uses port 8766, its own MIDI port names and its
#                           own paired devices: both apps can run at once. Its build number is
#                           next's commit count, which only goes up. Its icon (AppIconBeta.icns)
#                           has an amber BETA band, and its pages show a Beta stamp.
#
# macOS ties the Accessibility permission to the signature. Signed with the same certificate,
# a new version keeps it; signed "ad hoc", every build has to be allowed again. So it uses
# CODESIGN_IDENTITY, or the self-signed "Legacy Remote" certificate if this Mac has it.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(sed -n 's/^__version__ = "\(.*\)"/\1/p' bridge/legacy_remote/__init__.py)
case "${1:-}" in
  "") beta=false; name="Legacy Remote"; bundle_id=io.github.bsalgueiro.legacy-remote; build=$version ;;
  --beta) beta=true; name="Legacy Remote Beta Features"; bundle_id=io.github.bsalgueiro.legacy-remote.beta
    build=${BETA_BUILD:-$(git rev-list --count HEAD)} ;;     # make_beta.sh gives next's count
  *) echo "Usage: $0 [--beta]" >&2; exit 2 ;;
esac
tmp=$(mktemp -d)
app="$tmp/$name.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources/bridge"
# "none": leave out the back-deployment libraries. The app doesn't use what they add, and
# recent Command Line Tools don't have them for Intel.
for arch in arm64 x86_64; do
  xcrun swiftc -O -swift-version 5 -runtime-compatibility-version none -target $arch-apple-macosx11.0 macos/main.swift -o "$tmp/$arch"
done
lipo -create "$tmp/arm64" "$tmp/x86_64" -output "$app/Contents/MacOS/LegacyRemote"
sed -e "s/NAME/$name/g" -e "s/BUNDLE_ID/$bundle_id/" -e "s/BUILD/$build/" -e "s/VERSION/$version/" \
  macos/Info.plist > "$app/Contents/Info.plist"
if $beta; then
  /usr/libexec/PlistBuddy -c "Add :LegacyRemoteBeta bool true" "$app/Contents/Info.plist"
fi
cp LICENSE "$app/Contents/Resources/"
if $beta; then icon=AppIconBeta.icns; else icon=AppIcon.icns; fi
cp "macos/$icon" "$app/Contents/Resources/AppIcon.icns"
cp -R bridge/legacy_remote "$app/Contents/Resources/bridge/"
cp -R web "$app/Contents/Resources/"
find "$app" \( -name "__pycache__" -o -name ".DS_Store" \) -prune -exec rm -rf {} +
xattr -cr "$app"
identity=${CODESIGN_IDENTITY:-$(security find-identity -p codesigning | awk '/"Legacy Remote"/ { print $2; exit }')}
[ -n "$identity" ] || echo "No certificate: signing ad hoc"
codesign --force --timestamp=none --sign "${identity:--}" "$app"
codesign --verify --strict "$app"
mkdir -p dist
rm -rf "dist/$name.app"
mv "$app" dist/
rm -rf "$tmp"
if $beta; then
  echo "Built dist/$name.app (version $version, build $build)"
else
  echo "Built dist/$name.app (version $version)"
fi
