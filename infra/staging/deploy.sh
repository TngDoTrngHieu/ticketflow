#!/usr/bin/env bash
set -euo pipefail
umask 077

RELEASE_DIR=$(realpath "${1:?Pass the release directory}")
STAGING_DIR=$(realpath -m "${2:?Pass the staging state directory}")
mode=${3:-deploy}
if [[ $mode != deploy && $mode != rollback-compatible ]]; then
  echo "Unknown deployment mode" >&2
  exit 2
fi
mkdir -p "$STAGING_DIR"
exec 9>"$STAGING_DIR/.deploy.lock"
flock -w 60 9

# Select the compose variant and secrets without sourcing dotenv as code.
source "$RELEASE_DIR/common.sh"
for asset in BACKEND_IMAGE MIGRATE_IMAGE WEB_IMAGE; do
  if ! grep -Eq "^${asset}=[a-z0-9][a-z0-9.:_-]*(/[a-z0-9_-]+)+@sha256:[a-f0-9]{64}$" "$RELEASE_DIR/images.env"; then
    echo "Missing immutable reference for $asset" >&2
    exit 2
  fi
done

compose_stage config --quiet
if [[ $mode == deploy ]]; then
  compose_stage pull api worker web migrate postgres redis rabbitmq caddy
  compose_stage up -d --wait --wait-timeout 120 postgres redis rabbitmq
  "$RELEASE_DIR/db-maintenance.sh" backup "$RELEASE_DIR" "$STAGING_DIR"
  compose_stage run --rm --no-deps migrate
  if grep -qx 'STAGING_SEED_ADMIN=true' "${TICKETFLOW_ENV_FILE:-$STAGING_DIR/runtime.env}"; then
    compose_stage run --rm --no-deps stage-admin
  fi
else
  compose_stage pull api worker web
fi

compose_stage up --no-build --no-deps -d --wait --wait-timeout 90 api worker web
if [[ $mode == deploy ]]; then
  compose_stage up --no-build --no-deps -d caddy
  for attempt in {1..15}; do
    if compose_stage exec -T caddy caddy reload --config /etc/caddy/Caddyfile; then break; fi
    if [[ $attempt == 15 ]]; then exit 1; fi
    sleep 1
  done
fi
for name in postgres redis rabbitmq api worker web; do
  container=$(compose_stage ps -q "$name")
  if [[ -z $container || $(docker inspect --format '{{len .HostConfig.PortBindings}}' "$container") != 0 ]]; then
    echo "Unexpected container port exposure: $name" >&2
    exit 1
  fi
done
echo "Release containers are running; verify the public HTTPS endpoint."
