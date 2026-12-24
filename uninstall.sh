#!/usr/bin/env bash
set -euo pipefail

HOST_MANIFEST="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.pr_sidekick.host.json"

rm -f "$HOST_MANIFEST"
echo "Removed $HOST_MANIFEST"
echo "Remove the extension itself on chrome://extensions"
