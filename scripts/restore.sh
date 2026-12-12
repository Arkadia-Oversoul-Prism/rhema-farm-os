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
if (!meta.media || !Number.isInteger(meta.media.files) || !Number.isInteger(meta.media.bytes)) process.exit(1);
' "$BACKUP_SET/metadata.json" || fail "Backup metadata is missing or has an unsupported format."

db_url="${DATABASE_URL%%\?*}"
server_major="$(psql "$db_url" -tAc 'SHOW server_version_num' | cut -c1-2)"
pg_restore_bin="pg_restore"
pg_dump_bin="pg_dump"
if [ -x "/usr/lib/postgresql/$server_major/bin/pg_restore" ]; then
  pg_restore_bin="/usr/lib/postgresql/$server_major/bin/pg_restore"
  pg_dump_bin="/usr/lib/postgresql/$server_major/bin/pg_dump"
fi

client_major="$("$pg_restore_bin" --version | awk '{print $3}' | cut -d. -f1)"
if [ "$client_major" != "$server_major" ]; then
  fail "pg_restore major $client_major does not match server major $server_major; install matching client tools."
fi

"$pg_restore_bin" --list "$BACKUP_SET/database.dump" > /dev/null || fail "Database dump is unreadable or corrupt."

# A checksum proves the archive was not modified; it does not prove the entries
# are safe. Only flat regular files and plain directories are accepted.
validate_archive() {
  local archive="$1" listing types entry name type
  listing="$(tar -tzf "$archive")" || return 1
  while IFS= read -r entry; do
    [ -z "$entry" ] && continue
    case "$entry" in
      ./) continue ;;
      ./*) ;;
      *) echo "Unsafe archive entry: $entry" >&2; return 1 ;;
    esac
    name="${entry#./}"
    case "$name" in
      "" | . | .. | */*) echo "Unsafe archive entry: $entry" >&2; return 1 ;;
    esac
    printf '%s' "$name" | grep -Eq '^[A-Za-z0-9._-]+$' || {
      echo "Unsafe archive entry: $entry" >&2
      return 1
    }
  done <<< "$listing"

  types="$(tar -tvzf "$archive" | awk '{print substr($1,1,1)}')" || return 1
  while IFS= read -r type; do
    case "$type" in
      - | d) ;;
      *) echo "Unsafe archive object type: $type" >&2; return 1 ;;
    esac
  done <<< "$types"
}

validate_archive "$BACKUP_SET/media.tar.gz" || fail "Media archive contains unsafe entries."

media_tmp="$(mktemp -d)"
rollback_dir=""
ROLLBACK_FAILED=0
cleanup() {
  rm -rf "$media_tmp"
  if [ -n "$rollback_dir" ] && [ "$ROLLBACK_FAILED" = "0" ]; then
    rm -rf "$rollback_dir"
  fi
}
trap cleanup EXIT

tar -xzf "$BACKUP_SET/media.tar.gz" -C "$media_tmp" --no-same-owner --no-same-permissions \
  || fail "Media archive is unreadable or corrupt."

expected_files="$(node -e 'const fs=require("node:fs");const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String(m.media.files));' "$BACKUP_SET/metadata.json")"
actual_files="$(find "$media_tmp" -type f | wc -l | tr -d ' ')"
if [ "$actual_files" != "$expected_files" ]; then
  fail "Media archive contains $actual_files files but metadata expects $expected_files."
fi

expected_bytes="$(node -e 'const fs=require("node:fs");const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));process.stdout.write(String(m.media.bytes));' "$BACKUP_SET/metadata.json")"
actual_bytes="$(find "$media_tmp" -type f -printf '%s\n' | awk '{sum += $1} END {print sum + 0}')"
if [ "$actual_bytes" != "$expected_bytes" ]; then
  fail "Media archive contains $actual_bytes bytes but metadata expects $expected_bytes."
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

mkdir -p "$(dirname "$MEDIA_ROOT")" || fail "Could not prepare the media destination."

# Snapshot the target so a failed media swap can roll the database back.
rollback_dir="$(mktemp -d)"
"$pg_dump_bin" "$db_url" --format=custom --no-owner --no-privileges \
  --file="$rollback_dir/database.dump" \
  || fail "Could not snapshot the target database before restoring."

rollback_database() {
  if "$pg_restore_bin" --single-transaction --clean --if-exists --no-owner --no-privileges \
    --dbname="$db_url" "$rollback_dir/database.dump"; then
    echo "Database rolled back to its pre-restore state."
    return 0
  fi
  ROLLBACK_FAILED=1
  echo "CRITICAL: database rollback failed. Pre-restore dump kept at $rollback_dir/database.dump" >&2
  return 1
}

"$pg_restore_bin" --single-transaction --clean --if-exists --no-owner --no-privileges \
  --dbname="$db_url" "$BACKUP_SET/database.dump" \
  || fail "Database restore failed."

media_previous=""
if [ -e "$MEDIA_ROOT" ]; then
  media_previous="${MEDIA_ROOT}.pre-restore-$(date -u +%Y%m%dT%H%M%SZ)"
  if ! mv "$MEDIA_ROOT" "$media_previous"; then
    if ! rollback_database; then
      echo "Restore failed and the database could not be rolled back. Pre-restore dump: $rollback_dir/database.dump" >&2
      exit 1
    fi
    fail "Media directory could not be moved aside."
  fi
fi

if ! mv "$media_tmp" "$MEDIA_ROOT"; then
  if [ -n "$media_previous" ] && [ -d "$media_previous" ]; then
    mv "$media_previous" "$MEDIA_ROOT" \
      || echo "CRITICAL: previous media kept at $media_previous" >&2
  fi
  if ! rollback_database; then
    echo "Restore failed and the database could not be rolled back. Pre-restore dump: $rollback_dir/database.dump" >&2
    exit 1
  fi
  fail "Media swap failed."
fi
chmod 700 "$MEDIA_ROOT"

echo "Verified components: checksums.sha256, database.dump, media.tar.gz, metadata.json"
echo "Restore complete: $target_identity"
