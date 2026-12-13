#!/bin/bash
# Build Legacy Remote Beta Features from the next branch, apart from the stable app:
#   dist/Legacy Remote Beta Features.app   (to open, or copy to /Applications next to Legacy Remote)
#   dist/Legacy-Remote-Beta-Features.zip   (for a GitHub pre-release: see the beta-release skill)
#
#   tools/make_beta.sh           builds the local next branch
#   tools/make_beta.sh <ref>     builds another branch or commit, e.g. origin/next
#
# It builds in a temporary worktree, so the checkout here isn't switched or touched, and it never
# builds or replaces dist/Legacy Remote.app. The stable build and release stay tools/make_release.sh
# (from main).
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
ref=${1:-next}
commit=$(git rev-parse --verify "$ref^{commit}")
name="Legacy Remote Beta Features"

tree=$(mktemp -d)/next
git worktree add --quiet --detach "$tree" "$commit"
trap 'git -C "$root" worktree remove --force "$tree"; rm -rf "$(dirname "$tree")"' EXIT

if ! grep -q -- "--beta" "$tree/macos/build.sh"; then
  echo "$ref can't build $name yet: merge the beta-builds branch into it first." >&2
  exit 1
fi
(cd "$tree" && ./macos/build.sh --beta)
build=$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" "$tree/dist/$name.app/Contents/Info.plist")

mkdir -p dist
rm -rf "dist/$name.app" dist/Legacy-Remote-Beta-Features.zip
cp -R "$tree/dist/$name.app" dist/
(cd dist && zip -qr -X -y Legacy-Remote-Beta-Features.zip "$name.app")
echo "Built dist/$name.app and dist/Legacy-Remote-Beta-Features.zip"
echo "Build $build from $ref ($(git rev-parse --short "$commit"))"
