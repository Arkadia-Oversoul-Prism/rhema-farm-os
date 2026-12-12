#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must be set}"
: "${BACKUP_FILE:?BACKUP_FILE must point at a pg_dump custom-format file}"

if [ -f "$BACKUP_FILE.sha256" ]; then
  sha256sum --check "$BACKUP_FILE.sha256"
fi

echo "Restoring $BACKUP_FILE into the database in DATABASE_URL."
echo "This replaces the current schema and data in that database."
pg_restore --clean --if-exists --no-owner --no-privileges --dbname="${DATABASE_URL%%\?*}" "$BACKUP_FILE"
echo "Restore complete."
