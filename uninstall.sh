#!/usr/bin/env bash
set -euo pipefail

HOST_FILE="com.pr_sidekick.host.json"

if [ "$(uname)" = "Darwin" ]; then
  SUPPORT_DIR="$HOME/Library/Application Support"
  BROWSER_DIRS=("Google/Chrome" "Google/Chrome Beta" "Microsoft Edge" "Chromium" "BraveSoftware/Brave-Browser")
else
  SUPPORT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}"
  BROWSER_DIRS=("google-chrome" "google-chrome-beta" "microsoft-edge" "chromium" "BraveSoftware/Brave-Browser")
fi

for browser in "${BROWSER_DIRS[@]}"; do
  HOST_MANIFEST="$SUPPORT_DIR/$browser/NativeMessagingHosts/$HOST_FILE"
  if [ -f "$HOST_MANIFEST" ]; then
    rm -f "$HOST_MANIFEST"
    echo "Removed $HOST_MANIFEST"
  fi
done
echo "Checkouts of the isolated worktree mode are in ~/.pr-sidekick/worktrees"
echo "Remove the extension itself on the browser's extensions page"
