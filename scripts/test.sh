#!/usr/bin/env bash
# Runs the repo's test suites.
#
#   scripts/test.sh            everything
#   scripts/test.sh swift      Upright and MiniMe
#   scripts/test.sh js         Snap Vanish, unit
#   scripts/test.sh e2e        Snap Vanish in a real (headless) Chrome
#   scripts/test.sh tooling    CI routing, packaging and cask scripts
#
# SWIFT_SCRATCH=<dir> builds the Swift tests somewhere other than .build, so two
# runs can go at once without queueing on SwiftPM's lock.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

run_swift() {
    local flags=()
    local dev
    dev="$(xcode-select -p)"
    # Command Line Tools ship Swift Testing but leave it off every search path,
    # and have no XCTest at all. Full Xcode needs none of this.
    if [[ "$dev" == */CommandLineTools ]]; then
        local frameworks="$dev/Library/Developer/Frameworks"
        flags+=(--disable-xctest
                -Xswiftc -F -Xswiftc "$frameworks"
                -Xlinker -F -Xlinker "$frameworks"
                -Xlinker -rpath -Xlinker "$frameworks")
    fi
    if [[ -n "${SWIFT_SCRATCH:-}" ]]; then flags+=(--scratch-path "$SWIFT_SCRATCH"); fi
    # The +-expansion keeps macOS's bash 3.2 from calling an empty array unbound.
    swift test ${flags[@]+"${flags[@]}"}
}

run_node() {   # label, then test files
    local label="$1"; shift
    if [[ $# -eq 0 ]]; then
        echo "✗ no $label tests found" >&2
        return 1
    fi
    node --test "$@"
}

run_suite() {
    echo "› $1"
    shopt -s nullglob
    case "$1" in
        swift)   run_swift ;;
        js)      run_node js      extensions/*/test/unit/*.test.mjs ;;
        e2e)     run_node e2e     extensions/*/test/e2e/*.test.mjs ;;
        tooling) run_node tooling scripts/tests/*.test.mjs ;;
        *)       echo "✗ Unknown suite '$1' (swift, js, e2e, tooling)" >&2; return 2 ;;
    esac
}

if [[ $# -gt 0 ]]; then
    for suite in "$@"; do run_suite "$suite"; done
    exit 0
fi

# Run them all even when one fails: a report that stops at the first red suite
# hides whether the others are any better.
failed=()
for suite in swift js tooling e2e; do
    run_suite "$suite" || failed+=("$suite")
done
if [[ ${#failed[@]} -gt 0 ]]; then
    echo "✗ Failed: ${failed[*]}" >&2
    exit 1
fi
echo "✓ All suites passed"
