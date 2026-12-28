#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
HOST_NAME="com.pr_sidekick.host"
STORE_EXTENSION_ID="ooccifdelokainnojdbhkmpnfpnnefjp"
STORE_URL="https://chromewebstore.google.com/detail/ooccifdelokainnojdbhkmpnfpnnefjp"
MANIFEST="$ROOT/extension/manifest.json"

if [ "$(uname)" = "Darwin" ]; then
  SUPPORT_DIR="$HOME/Library/Application Support"
  BROWSER_DIRS=("Google/Chrome" "Google/Chrome Beta" "Microsoft Edge" "Chromium" "BraveSoftware/Brave-Browser")
else
  SUPPORT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}"
  BROWSER_DIRS=("google-chrome" "google-chrome-beta" "microsoft-edge" "chromium" "BraveSoftware/Brave-Browser")
fi

PYTHON="$(python3 -c 'import sys; print(sys.executable)')"
CLAUDE="$(command -v claude || true)"
CODEX="$(command -v codex || true)"
CURSOR="$(command -v cursor-agent || true)"
for tool in gh git; do
  if ! command -v "$tool" >/dev/null; then
    echo "PR Sidekick needs $tool. Install it and run this again." >&2
    exit 1
  fi
done
if [ -z "$CLAUDE$CODEX$CURSOR" ]; then
  echo "No coding agent found. Install Claude Code, Codex or the Cursor CLI and run this again." >&2
  exit 1
fi

if [ "$#" -gt 0 ]; then
  ROOTS=("$@")
else
  ROOTS=()
  for name in Documents code Code src source dev Dev Developer Development projects Projects work Work workspace Workspace repos Repos git Git github GitHub go/src; do
    candidate="$HOME/$name"
    [ -d "$candidate" ] || continue
    known=""
    for root in ${ROOTS[@]+"${ROOTS[@]}"}; do
      [ "$candidate" -ef "$root" ] && known="yes"
    done
    [ -n "$known" ] || ROOTS+=("$candidate")
  done
fi
if [ "${#ROOTS[@]}" -eq 0 ]; then
  echo "None of the usual project folders exists in $HOME. Clones will be looked up in the home folder itself;"
  echo "run ./install.sh <folder> ... to name the folders that hold your clones."
fi

EXTENSION_ID="$("$PYTHON" - "$MANIFEST" <<'PY'
import base64
import hashlib
import json
import subprocess
import sys

manifest_path = sys.argv[1]
with open(manifest_path) as manifest_file:
    manifest = json.load(manifest_file)
if "key" not in manifest:
    private_key = subprocess.run(["openssl", "genrsa", "2048"], capture_output=True, check=True).stdout
    public_key = subprocess.run(
        ["openssl", "rsa", "-pubout", "-outform", "DER"], input=private_key, capture_output=True, check=True
    ).stdout
    manifest["key"] = base64.b64encode(public_key).decode()
    with open(manifest_path, "w") as manifest_file:
        json.dump(manifest, manifest_file, indent=2)
        manifest_file.write("\n")
digest = hashlib.sha256(base64.b64decode(manifest["key"])).hexdigest()[:32]
print("".join(chr(ord("a") + int(character, 16)) for character in digest))
PY
)"

"$PYTHON" - "$ROOT/host/config.json" "$CLAUDE" "$CODEX" "$CURSOR" "$PATH" ${ROOTS[@]+"${ROOTS[@]}"} <<'PY'
import json
import sys

config_path, claude, codex, cursor, path, *roots = sys.argv[1:]
try:
    with open(config_path) as config_file:
        config = json.load(config_file)
except (OSError, ValueError):
    config = {}
config.update({"path": path, "roots": roots})
for name, executable in (("claude", claude), ("codex", codex), ("cursor", cursor)):
    if executable:
        config[name] = executable
    else:
        config.pop(name, None)
with open(config_path, "w") as config_file:
    json.dump(config, config_file, indent=2)
    config_file.write("\n")
PY

cat > "$ROOT/host/run-host.sh" <<EOF
#!/bin/sh
exec "$PYTHON" "$ROOT/host/host.py"
EOF
chmod +x "$ROOT/host/run-host.sh"

INSTALLED=()
for browser in "${BROWSER_DIRS[@]}"; do
  [ -d "$SUPPORT_DIR/$browser" ] || [ "$browser" = "${BROWSER_DIRS[0]}" ] || continue
  HOSTS_DIR="$SUPPORT_DIR/$browser/NativeMessagingHosts"
  mkdir -p "$HOSTS_DIR"
  INSTALLED+=("$HOSTS_DIR/$HOST_NAME.json")
  "$PYTHON" - "$HOSTS_DIR/$HOST_NAME.json" "$HOST_NAME" "$ROOT/host/run-host.sh" "$EXTENSION_ID" $STORE_EXTENSION_ID <<'PY'
import json
import sys

manifest_path, name, host_path, *extension_ids = sys.argv[1:]
with open(manifest_path, "w") as manifest_file:
    json.dump(
        {
            "name": name,
            "description": "Runs local coding agents for PR Sidekick",
            "path": host_path,
            "type": "stdio",
            "allowed_origins": [f"chrome-extension://{extension_id}/" for extension_id in extension_ids],
        },
        manifest_file,
        indent=2,
    )
    manifest_file.write("\n")
PY
done

echo "Extension id: $EXTENSION_ID"
printf 'Native host:  %s\n' "${INSTALLED[@]}"
echo "Agents:       ${CLAUDE:+claude }${CODEX:+codex }${CURSOR:+cursor}"
echo "Scan roots:   ${ROOTS[*]:-(none, the home folder is searched)}"
echo
if [ -n "$STORE_URL" ]; then
  echo "Next: add the extension from the Chrome Web Store, if you have not yet:"
  echo "  $STORE_URL"
  echo "Or load it unpacked from $ROOT/extension (chrome://extensions, Developer mode, Load unpacked)."
else
  echo "Next: open chrome://extensions (edge://extensions, brave://extensions), enable Developer mode, click Load unpacked and select:"
  echo "  $ROOT/extension"
fi
echo "Then open a pull request on GitHub: the panel finds the local host on its own."
