#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUILD="$(mktemp -d)"
trap 'rm -rf "$BUILD"' EXIT

cp -R "$ROOT/extension" "$BUILD/extension"
VERSION="$(python3 - "$BUILD/extension/manifest.json" <<'PY'
import json
import sys

path = sys.argv[1]
with open(path) as manifest_file:
    manifest = json.load(manifest_file)
manifest.pop("key", None)
with open(path, "w") as manifest_file:
    json.dump(manifest, manifest_file, indent=2)
    manifest_file.write("\n")
print(manifest["version"])
PY
)"

mkdir -p "$ROOT/dist"
ARCHIVE="$ROOT/dist/pr-sidekick-$VERSION.zip"
rm -f "$ARCHIVE"
(cd "$BUILD/extension" && zip --quiet --recurse-paths "$ARCHIVE" . --exclude "*.DS_Store")
echo "$ARCHIVE"
