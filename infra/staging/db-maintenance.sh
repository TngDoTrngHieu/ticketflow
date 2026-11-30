#!/usr/bin/env bash
set -euo pipefail
umask 077

mode=${1:?Use backup or verify-restore}
RELEASE_DIR=$(realpath "${2:?Pass the release directory}")
STAGING_DIR=$(realpath "${3:?Pass the staging state directory}")
source "$RELEASE_DIR/common.sh"
case "$mode" in
  backup)
    mkdir -p "$STAGING_DIR/backups"
    target=$(mktemp "$STAGING_DIR/backups/ticketflow-$(date -u +%Y%m%dT%H%M%S)-XXXXXXXX")
    trap 'rm -f -- "$target"' EXIT
    compose_stage exec -T postgres sh -c 'exec pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' >"$target"
    compose_stage exec -T postgres pg_restore --list <"$target" >/dev/null
    mv "$target" "$target.dump"
    printf 'PostgreSQL backup verified by pg_restore --list: %s\n' "$target.dump"
    ;;
  verify-restore)
    dump=$(realpath "${4:?Pass a dump file}")
    verify_db="tf_restore_$(od -An -N8 -tx8 /dev/urandom | tr -d '[:space:]')"
    database_tool createdb "$verify_db"
    trap 'database_tool dropdb --if-exists "$verify_db"' EXIT
    database_tool pg_restore --exit-on-error --no-owner -d "$verify_db" <"$dump"
    database_tool psql -At -v ON_ERROR_STOP=1 -d "$verify_db" -c \
      "SELECT json_build_object('migrations', (SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL), 'bookings', (SELECT count(*) FROM bookings), 'tickets', (SELECT count(*) FROM tickets), 'notifications', (SELECT count(*) FROM notifications));"
    ;;
  *)
    echo "Use backup or verify-restore" >&2
    exit 2
    ;;
esac
