#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must be set}"
: "${MEDIA_ROOT:?MEDIA_ROOT must be set}"

if [ ! -d "$MEDIA_ROOT" ]; then
  echo "Media directory not found: $MEDIA_ROOT" >&2
  exit 1
fi

backup_dir="${BACKUP_DIR:-./backups}"
mkdir -p "$backup_dir"
chmod 700 "$backup_dir"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
set_dir="$backup_dir/rhema-farm-os-$stamp-$$"
mkdir -p "$set_dir"
chmod 700 "$set_dir"

cleanup() {
  if [ "${BACKUP_OK:-0}" != "1" ]; then
    rm -rf "$set_dir"
    echo "Backup failed; partial set removed." >&2
  fi
}
trap cleanup EXIT

db_url="${DATABASE_URL%%\?*}"
server_major="$(psql "$db_url" -tAc 'SHOW server_version_num' | cut -c1-2)"
pg_dump_bin="pg_dump"
pg_restore_bin="pg_restore"
if [ -x "/usr/lib/postgresql/$server_major/bin/pg_dump" ]; then
  pg_dump_bin="/usr/lib/postgresql/$server_major/bin/pg_dump"
  pg_restore_bin="/usr/lib/postgresql/$server_major/bin/pg_restore"
fi

client_major="$("$pg_dump_bin" --version | awk '{print $3}' | cut -d. -f1)"
if [ "$client_major" != "$server_major" ]; then
  echo "pg_dump major $client_major does not match server major $server_major; install matching client tools." >&2
  exit 1
fi

"$pg_dump_bin" "$db_url" --format=custom --no-owner --no-privileges --file="$set_dir/database.dump"
"$pg_restore_bin" --list "$set_dir/database.dump" > /dev/null

tar -czf "$set_dir/media.tar.gz" -C "$MEDIA_ROOT" .
tar -tzf "$set_dir/media.tar.gz" > /dev/null

media_files="$(find "$MEDIA_ROOT" -type f | wc -l | tr -d ' ')"
media_bytes="$(find "$MEDIA_ROOT" -type f -printf '%s\n' | awk '{sum += $1} END {print sum + 0}')"
node "$(dirname "$0")/backup-metadata.js" "$set_dir/metadata.json" "$media_files" "$media_bytes"

(
  cd "$set_dir"
  sha256sum database.dump media.tar.gz metadata.json > checksums.sha256
)

BACKUP_OK=1
echo "Backup set: $set_dir"
echo "Components: database.dump, media.tar.gz, metadata.json, checksums.sha256"
echo "Media files: $media_files ($media_bytes bytes)"
echo "Store a copy off the server and keep it encrypted."
