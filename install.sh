#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
HOST_NAME="com.pr_sidekick.host"
MANIFEST="$ROOT/extension/manifest.json"
HOSTS_DIR="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"

PYTHON="$(python3 -c 'import sys; print(sys.executable)')"
CLAUDE="$(command -v claude)"
CODEX="$(command -v codex || true)"
command -v gh >/dev/null
command -v git >/dev/null

if [ "$#" -gt 0 ]; then
  ROOTS=("$@")
else
  ROOTS=()
  for candidate in "$HOME/Documents" "$HOME/code" "$HOME/src" "$HOME/Projects" "$HOME/dev" "$HOME/work" "$HOME/repos"; do
    [ -d "$candidate" ] && ROOTS+=("$candidate")
  done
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

"$PYTHON" - "$ROOT/host/config.json" "$CLAUDE" "$CODEX" "$PATH" "${ROOTS[@]}" <<'PY'
import json
import sys

config_path, claude, codex, path, *roots = sys.argv[1:]
try:
    with open(config_path) as config_file:
        config = json.load(config_file)
except (OSError, ValueError):
    config = {}
config.update({"claude": claude, "path": path, "roots": roots})
if codex:
    config["codex"] = codex
with open(config_path, "w") as config_file:
    json.dump(config, config_file, indent=2)
    config_file.write("\n")
PY

cat > "$ROOT/host/run-host.sh" <<EOF
#!/bin/sh
exec "$PYTHON" "$ROOT/host/host.py"
EOF
chmod +x "$ROOT/host/run-host.sh"

mkdir -p "$HOSTS_DIR"
"$PYTHON" - "$HOSTS_DIR/$HOST_NAME.json" "$HOST_NAME" "$ROOT/host/run-host.sh" "$EXTENSION_ID" <<'PY'
import json
import sys

manifest_path, name, host_path, extension_id = sys.argv[1:]
with open(manifest_path, "w") as manifest_file:
    json.dump(
        {
            "name": name,
            "description": "Runs local coding agents for PR Sidekick",
            "path": host_path,
            "type": "stdio",
            "allowed_origins": [f"chrome-extension://{extension_id}/"],
        },
        manifest_file,
        indent=2,
    )
    manifest_file.write("\n")
PY

echo "Extension id: $EXTENSION_ID"
echo "Native host:  $HOSTS_DIR/$HOST_NAME.json"
echo "Scan roots:   ${ROOTS[*]}"
echo
echo "Next: open chrome://extensions, enable Developer mode, click Load unpacked and select:"
echo "  $ROOT/extension"
