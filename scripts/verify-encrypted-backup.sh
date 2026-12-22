#!/usr/bin/env bash
set -euo pipefail

# Local helper for validating a downloaded age-encrypted backup.
# The private age identity must be supplied through AGE_IDENTITY_FILE and
# must never be committed to the repository or stored beside the archive.
: "${AGE_IDENTITY_FILE:?Set AGE_IDENTITY_FILE to a protected age identity file}"
: "${ENCRYPTED_BACKUP:?Set ENCRYPTED_BACKUP to the downloaded .age archive}"
command -v age >/dev/null
command -v tar >/dev/null
test -f "$AGE_IDENTITY_FILE"
test -f "$ENCRYPTED_BACKUP"
umask 077
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
age -d -i "$AGE_IDENTITY_FILE" -o "$work/backup.tar.gz" "$ENCRYPTED_BACKUP"
tar -tzf "$work/backup.tar.gz" >/dev/null
mkdir "$work/unpacked"
tar -xzf "$work/backup.tar.gz" -C "$work/unpacked"
(cd "$work/unpacked" && sha256sum --check --strict database.dump.sha256)
pg_restore --list "$work/unpacked/database.dump" >/dev/null
echo "Encrypted archive decrypted; checksum and PostgreSQL archive validation passed."
