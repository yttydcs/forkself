#!/bin/sh
set -eu
umask 077
# Unset and explicitly empty new keys have different meanings.
home_dir="${HOME:-/home/node}"
FORKSELF_CONTROLLER_URL="${FORKSELF_CONTROLLER_URL-${AI_BUILDER_CONTROLLER_URL-}}"
: "${FORKSELF_CONTROLLER_URL:?FORKSELF_CONTROLLER_URL is required}"
data_dir="$home_dir/.forkself"
config_name=node.json
old_state="$home_dir/.ai-builder/node-state.json"
if [ -e "$old_state" ] && [ -e "$data_dir/node-state.json" ] && [ -z "${FORKSELF_NODE_STATE+x}${AI_BUILDER_NODE_STATE+x}" ]; then
  echo "Two worker state files found. Set FORKSELF_NODE_STATE to the intended identity." >&2
  exit 1
fi
if [ -e "$old_state" ] && [ "${FORKSELF_NODE_STATE-${AI_BUILDER_NODE_STATE-$old_state}}" = "$old_state" ]; then
  data_dir="$home_dir/.ai-builder"
  config_name=node-config.json
fi
export FORKSELF_NODE_CONFIG="${FORKSELF_NODE_CONFIG-${AI_BUILDER_NODE_CONFIG-$data_dir/$config_name}}"
export FORKSELF_NODE_STATE="${FORKSELF_NODE_STATE-${AI_BUILDER_NODE_STATE-$data_dir/node-state.json}}"
: "${FORKSELF_NODE_CONFIG:?FORKSELF_NODE_CONFIG cannot be empty}"
: "${FORKSELF_NODE_STATE:?FORKSELF_NODE_STATE cannot be empty}"
if [ "$FORKSELF_NODE_CONFIG" = "$FORKSELF_NODE_STATE" ]; then
  echo "FORKSELF_NODE_CONFIG and FORKSELF_NODE_STATE must use separate files." >&2
  exit 1
fi
worker_name="${FORKSELF_WORKER_NAME-${AI_BUILDER_WORKER_NAME:-$(hostname)}}"
worker_roots="${FORKSELF_ROOTS-${AI_BUILDER_ROOTS:-/workspace}}"
worker_capacity="${FORKSELF_CAPACITY-${AI_BUILDER_CAPACITY:-1}}"
mkdir -p "$(dirname "$FORKSELF_NODE_CONFIG")" "$(dirname "$FORKSELF_NODE_STATE")"
chmod -R go-rwx "$(dirname "$FORKSELF_NODE_CONFIG")" "$(dirname "$FORKSELF_NODE_STATE")" 2>/dev/null || true
if [ -d "$home_dir/.ssh" ]; then
  chmod -R go-rwx "$home_dir/.ssh" 2>/dev/null || true
fi
if [ -f "$FORKSELF_NODE_STATE" ]; then
  chmod 0600 "$FORKSELF_NODE_STATE"
fi
if command -v git >/dev/null 2>&1; then
  git config --global --replace-all safe.directory /workspace 2>/dev/null || true
fi
temporary="$(mktemp "${FORKSELF_NODE_CONFIG}.XXXXXX")"
trap 'rm -f "$temporary"' EXIT HUP INT TERM
if command -v jq >/dev/null 2>&1; then
  jq --null-input --arg controller "$FORKSELF_CONTROLLER_URL" --arg name "$worker_name" --arg roots "$worker_roots" --arg cap "$worker_capacity" '
    {controllerUrl:$controller,allowInsecureHTTP:($controller|startswith("http://")),name:$name,capacity:($cap|tonumber),
     roots:(if ($roots|startswith("[")) then ($roots|fromjson) else ($roots|split(",")) end),
     disableAutoDiscovery:false,pollIntervalMs:1000,heartbeatIntervalMs:5000,
     harnesses:[]}' > "$temporary"
elif command -v node >/dev/null 2>&1; then
  node - "$FORKSELF_CONTROLLER_URL" "$worker_name" "$worker_roots" "$worker_capacity" > "$temporary" <<'JS'
const [controller, name, rootsRaw, capRaw] = process.argv.slice(2);
const roots = rootsRaw.startsWith("[") ? JSON.parse(rootsRaw) : rootsRaw.split(",");
const capacity = Math.max(1, Number.parseInt(capRaw, 10) || 1);
process.stdout.write(JSON.stringify({
  controllerUrl: controller,
  allowInsecureHTTP: controller.startsWith("http://"),
  name,
  capacity,
  roots,
  disableAutoDiscovery: false,
  pollIntervalMs: 1000,
  heartbeatIntervalMs: 5000,
  harnesses: [],
}));
JS
else
  python3 - "$FORKSELF_CONTROLLER_URL" "$worker_name" "$worker_roots" "$worker_capacity" > "$temporary" <<'PY'
import json, sys
controller, name, roots_raw, cap_raw = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
roots = json.loads(roots_raw) if roots_raw.startswith("[") else roots_raw.split(",")
try:
    capacity = max(1, int(cap_raw))
except ValueError:
    capacity = 1
print(json.dumps({
    "controllerUrl": controller,
    "allowInsecureHTTP": controller.startswith("http://"),
    "name": name,
    "capacity": capacity,
    "roots": roots,
    "disableAutoDiscovery": False,
    "pollIntervalMs": 1000,
    "heartbeatIntervalMs": 5000,
    "harnesses": [],
}))
PY
fi
mv -f "$temporary" "$FORKSELF_NODE_CONFIG"
trap - EXIT HUP INT TERM
exec /usr/local/bin/forkself-node
