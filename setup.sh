#!/usr/bin/env bash
set -euo pipefail

REPOSITORY="${PR_SIDEKICK_REPOSITORY:-https://github.com/pabragin/pr-sidekick.git}"
TARGET="${PR_SIDEKICK_HOME:-$HOME/.pr-sidekick/app}"

for tool in git python3 gh; do
  if ! command -v "$tool" >/dev/null; then
    echo "PR Sidekick needs $tool. Install it and run this again." >&2
    exit 1
  fi
done

if [ -d "$TARGET/.git" ]; then
  git -C "$TARGET" pull --ff-only --quiet
else
  mkdir -p "$(dirname "$TARGET")"
  git clone --depth 1 --quiet "$REPOSITORY" "$TARGET"
fi

exec "$TARGET/install.sh" "$@"
