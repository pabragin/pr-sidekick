#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

echo "== syntax"
python3 -m py_compile host/*.py tests/host/*.py
for file in extension/*.js tests/extension/*.js; do
  node --check "$file"
done
for file in install.sh uninstall.sh setup.sh scripts/package.sh tests/run.sh; do
  bash -n "$file"
done
python3 -c "import json; json.load(open('extension/manifest.json'))"

echo "== host"
python3 -W error::ResourceWarning -m unittest discover -s tests/host -p "test_*.py"

echo "== extension"
node --test tests/extension/*.test.js
