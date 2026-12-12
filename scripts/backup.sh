#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must be set}"
dir="${BACKUP_DIR:-./backups}"
mkdir -p "$dir"
chmod 700 "$dir"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="$dir/rhema-farm-os-$stamp.dump"

pg_dump "${DATABASE_URL%%\?*}" --format=custom --no-owner --no-privileges --file="$file"
chmod 600 "$file"
sha256sum "$file" > "$file.sha256"

echo "Backup written: $file"
echo "Checksum: $(cat "$file.sha256")"
echo "Store a copy off the server and keep it encrypted."
