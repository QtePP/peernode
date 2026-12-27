#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ "$(uname -s)-$(uname -m)" != "Darwin-arm64" ]]; then
  echo "Skydive desktop support requires Apple silicon and macOS 26+." >&2
  exit 1
fi
mkdir -p output
build_dir="$(mktemp -d output/build.XXXXXXXX)"
trap 'rm -rf "$build_dir"' EXIT
if [[ "${1:-}" = "--test-lock" ]]; then
  xcrun swiftc -target arm64-apple-macosx26.0 -D PEERNODE_LOCK_TEST -whole-module-optimization -warnings-as-errors native/*.swift lock-check.swift -o "$build_dir/lock-check"
  "$build_dir/lock-check"
  exit 0
fi
xcrun swiftc -target arm64-apple-macosx26.0 -whole-module-optimization -O -warnings-as-errors native/*.swift -o "$build_dir/skydive-bridge"
codesign --verify --strict "$build_dir/skydive-bridge"
mv "$build_dir/skydive-bridge" output/skydive-bridge
if [[ "${1:-}" = "--test-ocr" ]]; then
  xcrun swiftc -target arm64-apple-macosx26.0 -whole-module-optimization native/Overlay.swift ocr-check.swift -o "$build_dir/ocr-check"
  "$build_dir/ocr-check"
fi
