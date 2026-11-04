#!/usr/bin/env bash
# Downloads MediaPipe Tasks Vision (runtime + models) into src/vendor/.
#
# These are deliberately NOT committed: together they're ~30MB of binaries, and
# a git repo is the wrong place for them. They're fetched here for local
# development and by .github/workflows/package.yml when building the zip, so
# the zip you install is fully self-contained and never phones home.
#
# Everything lands in one directory because FilesetResolver.forVisionTasks()
# takes a single base path and appends the wasm filenames itself.
set -euo pipefail

VERSION="0.10.18"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/src/vendor"
CDN="https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}"
MODELS="https://storage.googleapis.com/mediapipe-models"

mkdir -p "$OUT"

get() {   # url dest
  local url="$1" dest="$2"
  if [ -s "$dest" ]; then
    echo "  have  $(basename "$dest")"
    return
  fi
  echo "  get   $(basename "$dest")"
  curl -fsSL --retry 3 --retry-delay 2 "$url" -o "$dest.tmp"
  # A CDN 404 page is a 200 with HTML in it; catch that before it becomes a
  # baffling WASM error at runtime.
  if [ ! -s "$dest.tmp" ]; then
    echo "::error::empty download: $url" >&2; rm -f "$dest.tmp"; exit 1
  fi
  mv "$dest.tmp" "$dest"
}

echo "MediaPipe Tasks Vision ${VERSION} -> src/vendor/"
get "${CDN}/vision_bundle.mjs"                     "$OUT/vision_bundle.mjs"
get "${CDN}/wasm/vision_wasm_internal.js"          "$OUT/vision_wasm_internal.js"
get "${CDN}/wasm/vision_wasm_internal.wasm"        "$OUT/vision_wasm_internal.wasm"
get "${CDN}/wasm/vision_wasm_nosimd_internal.js"   "$OUT/vision_wasm_nosimd_internal.js"
get "${CDN}/wasm/vision_wasm_nosimd_internal.wasm" "$OUT/vision_wasm_nosimd_internal.wasm"

echo "Models -> src/vendor/"
get "${MODELS}/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite" \
    "$OUT/selfie_segmenter.tflite"
get "${MODELS}/hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task" \
    "$OUT/hand_landmarker.task"

echo
echo "Vendor contents:"
ls -lh "$OUT" | tail -n +2 | awk '{printf "  %-38s %s\n", $9, $5}'
echo "Total: $(du -sh "$OUT" | cut -f1)"
