#!/usr/bin/env bash
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL must be set}"
: "${BACKUP_SET:?BACKUP_SET must point at a backup set directory}"
: "${MEDIA_ROOT:?MEDIA_ROOT must be set}"

fail() {
  echo "$1 Nothing was restored." >&2
  exit 1
}

if [ ! -d "$BACKUP_SET" ]; then
  fail "Backup set not found: $BACKUP_SET."
fi

for component in metadata.json database.dump media.tar.gz checksums.sha256; do
  [ -f "$BACKUP_SET/$component" ] || fail "Missing backup component: $component."
done

for component in database.dump media.tar.gz; do
  grep -q "  $component\$" "$BACKUP_SET/checksums.sha256" \
    || fail "checksums.sha256 does not cover $component."
done

echo "Verifying checksums..."
(
  cd "$BACKUP_SET"
  sha256sum --check --strict checksums.sha256
) || fail "Checksum verification failed."

node -e '
const fs = require("node:fs");
const meta = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
if (meta.format !== "rhema-farm-os-backup" || meta.version !== 1) process.exit(1);
if (!meta.media || !Number.isInteger(meta.media.files)) process.exit(1);
' "$BACKUP_SET/metadata.json" || fail "Backup metadata is missing or has an unsupported format."

db_url="${DATABASE_URL%%\?*}"
server_major="$(psql "$db_url" -tAc 'SHOW server_version_num' | cut -c1-2)"
pg_restore_bin="pg_restore"
if [ -x "/usr/lib/postgresql/$server_major/bin/pg_restore" ]; then
  pg_restore_bin="/usr/lib/postgresql/$server_major/bin/pg_restore"
fi

client_major="$("$pg_restore_bin" --version | awk '{print $3}' | cut -d. -f1)"
if [ "$client_major" != "$server_major" ]; then
  fail "pg_restore major $client_major does not match server major $server_major; install matching client tools."
fi

"$pg_restore_bin" --list "$BACKUP_SET/database.dump" > /dev/null || fail "Database dump is unreadable or corrupt."

media_tmp="$(mktemp -d)"
trap 'rm -rf "$media_tmp"' EXIT
tar -xzf "$BACKUP_SET/media.tar.gz" -C "$media_tmp" || fail "Media archive is unreadable or corrupt."

expected_files="$(node -e 'const fs=require("node:fs");const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String(m.media.files));' "$BACKUP_SET/metadata.json")"
actual_files="$(find "$media_tmp" -type f | wc -l | tr -d ' ')"
if [ "$actual_files" != "$expected_files" ]; then
  fail "Media archive contains $actual_files files but metadata expects $expected_files."
fi

target_db="$(node -e 'const u=new URL(process.env.DATABASE_URL);process.stdout.write(u.pathname.replace(/^\//,""));')"
target_identity="$(node -e 'const u=new URL(process.env.DATABASE_URL);process.stdout.write(`${u.hostname}:${u.port||5432}/${u.pathname.replace(/^\//,"")}`);')"

echo "Target database: $target_identity"

confirm="${RESTORE_CONFIRM:-}"
if [ -z "$confirm" ]; then
  if [ ! -t 0 ]; then
    fail "Refusing a non-interactive restore without RESTORE_CONFIRM."
  fi
  read -r -p "Type the database name ($target_db) to continue: " confirm
fi

if [ "$confirm" != "$target_db" ]; then
  fail "Target confirmation did not match $target_db."
fi

if [ ! -t 0 ]; then
  [ "${RESTORE_ALLOW_NON_PROD:-0}" = "1" ] \
    || fail "Set RESTORE_ALLOW_NON_PROD=1 for an automated restore."
  case "$target_db" in
    *_test | *_restore | *_scratch | *_drill) ;;
    *) fail "Refusing an automated restore into '$target_db'. Use a disposable database name." ;;
  esac
fi

"$pg_restore_bin" --single-transaction --clean --if-exists --no-owner --no-privileges --dbname="$db_url" "$BACKUP_SET/database.dump" \
  || fail "Database restore failed."

mkdir -p "$(dirname "$MEDIA_ROOT")"
if [ -d "$MEDIA_ROOT" ]; then
  previous="${MEDIA_ROOT}.pre-restore-$(date -u +%Y%m%dT%H%M%SZ)"
  mv "$MEDIA_ROOT" "$previous"
  echo "Previous media kept at: $previous"
fi
mv "$media_tmp" "$MEDIA_ROOT"
chmod 700 "$MEDIA_ROOT"
trap - EXIT

echo "Verified components: checksums.sha256, database.dump, media.tar.gz, metadata.json"
echo "Restore complete: $target_identity"
