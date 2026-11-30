#!/usr/bin/env bash
# Source this from a release directory after setting the two absolute paths.
: "${RELEASE_DIR:?}" "${STAGING_DIR:?}"
compose_stage() {
  env -u BACKEND_IMAGE -u MIGRATE_IMAGE -u WEB_IMAGE docker compose --project-name "${TICKETFLOW_COMPOSE_PROJECT:-ticketflow-staging}" \
    --env-file "${TICKETFLOW_ENV_FILE:-$STAGING_DIR/runtime.env}" --env-file "$RELEASE_DIR/images.env" \
    -f "$RELEASE_DIR/compose.yaml" -f "$RELEASE_DIR/compose.staging.yaml" "$@"
}

database_tool() {
  compose_stage exec -T postgres sh -c 'exec "$@" -U "$POSTGRES_USER"' sh "$@"
}
