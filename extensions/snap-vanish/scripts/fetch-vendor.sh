#!/usr/bin/env bash
# Downloads MediaPipe Tasks Vision (runtime + models) into src/vendor/.
#
# These are deliberately NOT committed: together they're ~18MB of binaries, and
# a git repo is the wrong place for them. They're fetched here for local
# development and by .github/workflows/extensions.yml when building the zip, so
# the zip you install is fully self-contained and never phones home.
#
# Only the SIMD build of the runtime: content.js names its files itself, and
# every Chrome that runs MV3 has WASM SIMD.
set -euo pipefail

VERSION="0.10.18"
MODEL_VERSION="1"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/src/vendor"
CDN="https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}"
MODELS="https://storage.googleapis.com/mediapipe-models"

mkdir -p "$OUT"

# Notes which versions the files are, so that a bump above replaces them. It lives
# next to them because CI caches the directory.
WANTED="mediapipe ${VERSION}, models ${MODEL_VERSION}"
HAVE="$(cat "$OUT/VERSION" 2>/dev/null || true)"
# From here until the end the files may be a mix, which the old note would hide if
# this stops half way and the bump is taken back.
if [ "$HAVE" != "$WANTED" ]; then rm -f "$OUT/VERSION"; fi

get() {   # url dest
  local url="$1" dest="$2"
  if [ "$HAVE" = "$WANTED" ] && [ -s "$dest" ]; then
    echo "  have  $(basename "$dest")"
    return
  fi
  echo "  get   $(basename "$dest")"
  curl -fsSL --retry 3 --retry-delay 2 "$url" -o "$dest.tmp"
  # A CDN 404 page is a 200 with HTML in it; catch that before it becomes a
  # baffling WASM error at runtime.
  if [ ! -s "$dest.tmp" ] \
    || head -c 512 "$dest.tmp" | LC_ALL=C grep -aqiE '<(!doctype|html|\?xml)'; then
    echo "::error::empty download, or a web page instead of the file: $url" >&2
    rm -f "$dest.tmp"; exit 1
  fi
  mv "$dest.tmp" "$dest"
}

echo "MediaPipe Tasks Vision ${VERSION} -> src/vendor/"
get "${CDN}/vision_bundle.mjs"                     "$OUT/vision_bundle.mjs"
get "${CDN}/wasm/vision_wasm_internal.js"          "$OUT/vision_wasm_internal.js"
get "${CDN}/wasm/vision_wasm_internal.wasm"        "$OUT/vision_wasm_internal.wasm"

echo "Models -> src/vendor/"
get "${MODELS}/image_segmenter/selfie_segmenter/float16/${MODEL_VERSION}/selfie_segmenter.tflite" \
    "$OUT/selfie_segmenter.tflite"
get "${MODELS}/hand_landmarker/hand_landmarker/float16/${MODEL_VERSION}/hand_landmarker.task" \
    "$OUT/hand_landmarker.task"
echo "$WANTED" > "$OUT/VERSION"

echo
echo "Vendor contents:"
ls -lh "$OUT" | tail -n +2 | awk '{printf "  %-38s %s\n", $9, $5}'
echo "Total: $(du -sh "$OUT" | cut -f1)"
