#!/usr/bin/env bash
# Sync a cask to its published GitHub release.
#
# Finds the newest finished release of the app (or takes a version as $2),
# downloads the zip, computes its sha256, and writes `version`, `sha256` and the
# release's tag into the cask — so you never hand-copy a checksum.
#
# Usage:
#   scripts/update-cask.sh                    # Upright, newest published version
#   scripts/update-cask.sh MiniMe             # MiniMe, newest published version
#   scripts/update-cask.sh MiniMe 0.1.0       # explicit version
#   TAP_DIR=~/Documents/homebrew-tap scripts/update-cask.sh MiniMe
#                                             # also commit here, copy to the tap, push both
#
# Run it AFTER the Build & Release workflow has finished.
set -euo pipefail

REPO="harshagv/healthbar"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

APP="${1:-Upright}"
APP_LOWER="$(echo "$APP" | tr '[:upper:]' '[:lower:]')"
CASK="Casks/${APP_LOWER}.rb"
PLIST="apps/${APP}/Resources/Info.plist"

if [ ! -f "$CASK" ]; then
  echo "✗ No cask at $CASK" >&2
  exit 1
fi
if [ ! -f "$PLIST" ]; then
  echo "✗ No Info.plist at $PLIST — is '$APP' the right app name?" >&2
  exit 1
fi

# CI commits the version it released to main, so by now GitHub is a commit ahead
# and would turn the push down.
if [ -n "${TAP_DIR:-}" ]; then
  git pull --ff-only --quiet
  git -C "$TAP_DIR" pull --ff-only --quiet
fi

# Ask which releases have the app rather than working out a tag. Usually that's
# v<version> for Upright and <app>-v<version> for the rest, but a hand-pushed v*
# tag puts every app on the one release. Without the dmg next to the zip the upload
# broke off, and finishing that release replaces the zip, checksum and all.
TAGS="$(gh api --paginate "repos/$REPO/releases" \
  --jq ".[] | select(.draft | not) | select(any(.assets[]; .name == \"${APP}.zip\") and any(.assets[]; .name == \"${APP}.dmg\")) | .tag_name")"
VERSION="${2:-$(sed 's/.*v//' <<< "$TAGS" | { grep -xE '[0-9]+([.][0-9]+)*' || true; } | sort -V | tail -1)}"
if [ "$APP" = "Upright" ]; then PREFIX="v"; else PREFIX="${APP_LOWER}-v"; fi
if ! grep -qxF "${PREFIX}${VERSION}" <<< "$TAGS"; then
  PREFIX="$(sed -nE "s/^(.*v)${VERSION//./\\.}\$/\1/p" <<< "$TAGS" | head -1)"
fi
if [ -z "$VERSION" ] || [ -z "$PREFIX" ]; then
  echo "✗ No published release has both ${APP}.zip and ${APP}.dmg${2:+ at version $2}" >&2
  exit 1
fi
TAG="${PREFIX}${VERSION}"

echo "› Fetching ${APP}.zip from release ${TAG}"
SHA="$(gh release download "$TAG" --repo "$REPO" --pattern "${APP}.zip" -O - | shasum -a 256 | awk '{print $1}')"
if [ -z "$SHA" ]; then
  echo "✗ Could not compute sha256 — is ${APP}.zip uploaded to release ${TAG}?" >&2
  exit 1
fi

# BSD (macOS) sed in-place edit.
sed -i '' -E "s/^  version \"[^\"]*\"/  version \"${VERSION}\"/" "$CASK"
sed -i '' -E "s/^  sha256 \"[^\"]*\"/  sha256 \"${SHA}\"/"       "$CASK"
sed -i '' -E "s|^(  url \".*/releases/download/)[^/]*(#\{version\}/)|\1${PREFIX}\2|" "$CASK"
echo "✓ ${CASK} → version ${VERSION}, sha256 ${SHA}, from ${TAG}"

# Commits a cask if it changed, and pushes if the remote lacks a commit to it. That
# may be one from an earlier run whose push failed.
push_cask() {   # repo, message
  local file="Casks/${APP_LOWER}.rb" waiting
  git -C "$1" add "$file"
  git -C "$1" diff --cached --quiet -- "$file" || git -C "$1" commit -m "$2" -- "$file"
  waiting="$(git -C "$1" log --oneline '@{upstream}..' -- "$file")"
  if [ -z "$waiting" ]; then
    echo "✓ $1: already on GitHub, nothing to push"
  else
    git -C "$1" push
    echo "✓ $1: pushed"
  fi
}

# Optional: commit here, mirror into the tap, and push both repos.
if [ -n "${TAP_DIR:-}" ]; then
  push_cask "$ROOT" "Cask: ${APP_LOWER} ${VERSION} (${SHA:0:12}…)"
  mkdir -p "${TAP_DIR}/Casks"
  cp "$CASK" "${TAP_DIR}/Casks/${APP_LOWER}.rb"
  push_cask "$TAP_DIR" "${APP_LOWER} ${VERSION}"
  echo "  Now run: brew update && brew reinstall --cask harshagv/tap/${APP_LOWER}"
fi
