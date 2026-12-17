#!/bin/bash
# Build Legacy Remote Beta Features: the next branch with this beta-builds branch merged in.
#   dist/Legacy Remote Beta Features.app   (to open, or copy to /Applications next to Legacy Remote)
#   dist/Legacy-Remote-Beta-Features.zip   (for a GitHub pre-release: see the beta-release skill)
#
#   tools/make_beta.sh           the local next branch
#   tools/make_beta.sh <ref>     another branch or commit, e.g. origin/next
#
# The beta's changes (its identifiers, icon, stamp and this script) live only on beta-builds and
# never go into next or main, since a release merges next into main. So each build merges them in a
# temporary worktree: the checkout here isn't switched or touched, and dist/Legacy Remote.app is never
# built or replaced. The merge is kept as a commit that's on no branch: tag it to publish (BETA_COMMIT
# below). Its build number is next's commit count, which only goes up.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
ref=${1:-next}
next_commit=$(git rev-parse --verify "$ref^{commit}")
beta_commit=$(git rev-parse --verify "beta-builds^{commit}")
name="Legacy Remote Beta Features"

if git merge-base --is-ancestor "$beta_commit" "$next_commit"; then
  echo "$ref already contains beta-builds, which must never be in next or main. Take it out first." >&2
  exit 1
fi

tree=$(mktemp -d)/beta
git worktree add --quiet --detach "$tree" "$next_commit"
trap 'git -C "$root" worktree remove --force "$tree"; rm -rf "$(dirname "$tree")"' EXIT

build=$(git -C "$tree" rev-list --count HEAD)
if ! git -C "$tree" merge --quiet --no-ff --no-edit -m "Beta Features build $build: $ref $(git rev-parse --short "$next_commit") with beta-builds $(git rev-parse --short "$beta_commit")" "$beta_commit"; then
  echo "beta-builds doesn't merge cleanly into $ref: update beta-builds (merge next into it and fix the conflicts), then try again." >&2
  exit 1
fi
merged=$(git -C "$tree" rev-parse HEAD)
(cd "$tree" && BETA_BUILD=$build ./macos/build.sh --beta)

mkdir -p dist
rm -rf "dist/$name.app" dist/Legacy-Remote-Beta-Features.zip
cp -R "$tree/dist/$name.app" dist/
(cd dist && zip -qr -X -y Legacy-Remote-Beta-Features.zip "$name.app")
echo "Built dist/$name.app and dist/Legacy-Remote-Beta-Features.zip"
echo "Build $build from $ref ($(git rev-parse --short "$next_commit")) with beta-builds ($(git rev-parse --short "$beta_commit"))"
echo "BETA_COMMIT=$merged"
