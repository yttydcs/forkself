#!/usr/bin/env bash
# Runs on the Compose host with values provided by deploy-prod.yml.
set -euo pipefail
umask 077
[[ "$SERVICE" == controller || "$SERVICE" == dashboard ]] || { echo 'Unknown service' >&2; exit 1; }
cd "$DEPLOY_DIR"
key="${SERVICE^^}_IMAGE"
last=".last-good-$SERVICE-image"
current="$(awk -v key="$key" -F= '$1 == key {print substr($0, length(key)+2)}' compose.env)"
if [[ ! "$current" =~ ^[a-zA-Z0-9._:/@-]+$ ]]; then
  echo "Expected one existing $key in compose.env for automatic rollback" >&2
  exit 1
fi
if [[ "$ROLLBACK" == true ]]; then
  [[ -s "$last" ]] || { echo "No healthy $SERVICE image recorded" >&2; exit 1; }
  target="$(cat "$last")"
else
  target="$REMOTE_IMAGE"
fi
[[ "$target" =~ ^[a-zA-Z0-9._:/@-]+$ ]] || { echo 'Invalid target image' >&2; exit 1; }
if [[ "$ROLLBACK" == false && "$USE_ACR" == true ]]; then
  docker pull "$target"
fi

compose=(docker compose --project-directory "$DEPLOY_DIR" --env-file compose.env)
tmp="$(mktemp ./compose.env.XXXXXX)"
trap 'rm -f "$tmp"' EXIT
apply_image() {
  local image="$1" container
  awk -v key="$key" -v img="$image" -F= '$1 == key {$0 = key "=" img} {print}' compose.env > "$tmp" || return 1
  mv "$tmp" compose.env || return 1
  "${compose[@]}" up -d --no-deps "$SERVICE" || return 1
  container="$("${compose[@]}" ps -q "$SERVICE")" || return 1
  [[ -n "$container" && "$(docker inspect -f '{{.Config.Image}}' "$container")" == "$image" ]] || return 1
  for _ in $(seq 1 30); do
    if curl -fsS --max-time 3 "$HEALTH_URL" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

if apply_image "$target"; then
  if [[ "$ROLLBACK" == false && "$current" != "$target" ]]; then
    printf '%s\n' "$current" > "$last"
  fi
  echo "Deployed $SERVICE successfully"
else
  echo "Deployment failed for $SERVICE, restoring previous image" >&2
  if ! apply_image "$current"; then
    echo "Rollback failed for $SERVICE, operator intervention required" >&2
  fi
  exit 1
fi
