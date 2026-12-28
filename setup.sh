#!/usr/bin/env bash
set -euo pipefail

REPOSITORY="${PR_SIDEKICK_REPOSITORY:-https://github.com/pabragin/pr-sidekick.git}"
TARGET="${PR_SIDEKICK_HOME:-$HOME/.pr-sidekick/app}"

MISSING=()
for tool in git python3 gh; do
  command -v "$tool" >/dev/null || MISSING+=("$tool")
done
if [ "${#MISSING[@]}" -gt 0 ]; then
  echo "PR Sidekick needs ${MISSING[*]}. Install with one of these and run this again:" >&2
  if [ "$(uname)" = "Darwin" ]; then
    echo "  brew install ${MISSING[*]/python3/python}" >&2
  else
    echo "  sudo apt install ${MISSING[*]}" >&2
    echo "  sudo dnf install ${MISSING[*]}" >&2
  fi
  exit 1
fi
if ! gh auth status >/dev/null 2>&1; then
  echo "GitHub CLI is not signed in. Run this, then run the setup again:" >&2
  echo "  gh auth login" >&2
  exit 1
fi
if ! command -v claude >/dev/null && ! command -v codex >/dev/null && ! command -v cursor-agent >/dev/null; then
  echo "No coding agent found. Install Claude Code, Codex or the Cursor CLI and run the setup again. Claude Code:" >&2
  echo "  curl -fsSL https://claude.ai/install.sh | bash" >&2
  exit 1
fi

if [ -d "$TARGET/.git" ]; then
  git -C "$TARGET" pull --ff-only --quiet
else
  mkdir -p "$(dirname "$TARGET")"
  git clone --depth 1 --quiet "$REPOSITORY" "$TARGET"
fi

exec "$TARGET/install.sh" "$@"
