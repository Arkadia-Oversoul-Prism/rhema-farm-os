# Backup and recovery readiness

Audit timestamp: 2026-12-24T22:12:00Z

## 1. Existing logical backup evidence

The repository contains a scheduled encrypted PostgreSQL backup workflow:

```text
.github/workflows/encrypted-dropbox-backup.yml
```

The latest scheduled run observed:

| Field | Value |
|---|---|
| Workflow | `encrypted-dropbox-backup` |
| Run | `51550182280` |
| Trigger | `schedule` on `main` |
| Created | 2026-12-24T08:55:52Z |
| Completed | 2026-12-24T08:56:31Z |
| Conclusion | `success` |
| Backup object | `rhema-farm-os-postgres-20261224T085628Z.tar.gz.age` |
| Upload message | `Encrypted PostgreSQL backup uploaded successfully.` |

The run log shows these steps completed:

```text
pg_dump "$DATABASE_URL" --format=custom --no-owner --no-privileges
pg_restore --list database.dump
sha256sum database.dump
tar -C ... -czf rhema-backup.tar.gz .
age -r "$AGE_RECIPIENT" -o rhema-backup.tar.gz.age rhema-backup.tar.gz
curl ... content.dropboxapi.com/2/files/upload ...
```

The run proves that a custom-format PostgreSQL dump was created, listed,
checksummed, encrypted with `age`, and uploaded to the configured Dropbox app folder.

### Fresh backup and retrieval

A fresh backup was triggered on `main` after the live preflight:

- Run `51675155351`, `workflow_dispatch`, success in 27 seconds
- Object `rhema-farm-os-postgres-20261224T220523Z.tar.gz.age`
- Read-only preflight run `51675803823` confirmed `BACKUP_DATABASE_URL` resolves to
  `rhema_farm_os` / `rhema_prod` / `br-hidden-pine-amipdgav`
- Restore drill run `51676100696` downloaded the object successfully:
  - encrypted size `25003` bytes
  - SHA-256 `edac47dfd33f3d70991123e9ae7099d4ae06e6a693f79e6a876908cdaaecf6d6`

The drill stopped before decryption because no age identity is configured.
Runs `51676100696` and `51678074572` checked `BACKUP_AGE_IDENTITY`,
`AGE_IDENTITY`, `AGE_PRIVATE_KEY`, `BACKUP_AGE_PRIVATE_KEY`, and
`BACKUP_AGE_KEY`; all are absent. The object exists and is retrievable; the
private age identity is not available.

### What remains unproven

- The encrypted object has not been decrypted, checksum-verified after
  decryption, or restored into a disposable PostgreSQL database.
- No Neon branch restore, PITR window, or restore-point timestamp was available through
  the Neon API (`401` without credentials).
- The existing `scripts/backup.sh` / `scripts/restore.sh` tests pass (`14/14`), but they
  validate local fixtures, not this Dropbox object.

## 2. Recovery options

### Option A — Neon branch restore / PITR

Neon can restore a branch or create a new branch from a point in time. This is the
fastest recovery path if the production branch has a usable restore window.

**Status: UNVERIFIED / BLOCKED.**

Cannot confirm:

- The plan's PITR retention window.
- The latest available restore point.
- Whether the migration role can create a restore branch.
- Whether a restore branch would receive a separate connection endpoint without
  disturbing production.

A human with Neon console/API access must establish this before migration.

### Option B — Restore the encrypted logical backup

The encrypted archive contains `database.dump` and its checksum. Recovery steps would
be:

1. Retrieve the `.age` archive from Dropbox.
2. Decrypt it with the matching `age` identity held by the backup custodian.
3. Verify the included `database.dump.sha256`.
4. Restore into a disposable database first with `pg_restore` and run schema/data checks.
5. Restore into production only under an authorized recovery procedure, with
   `--single-transaction --exit-on-error` where appropriate.

`scripts/restore.sh` documents a checksum-verified restore path for local backup sets,
including a pre-restore target snapshot and rollback. The encrypted Dropbox archive is a
database-only archive and does not contain the `metadata.json` and `media.tar.gz` set
that `scripts/restore.sh` expects; it would require a database-specific restore runbook.

**Status: PARTIAL.** A recent successful backup exists, but recoverability has not been
demonstrated for this object.

### Option C — Migration transaction rollback

Prisma applies each migration file in a transaction on PostgreSQL in the observed
version. A deliberate failure probe was run on a disposable database:

- Migration `99999999999999_failure_probe` created `TxProbe` then ran `SELECT 1/0`.
- Prisma returned `P3018`.
- `TxProbe` did not exist afterward.
- A failed migration row was recorded in `_prisma_migrations`.

This means a failing migration does not leave its own DDL half-applied. It does **not**
mean the whole three-migration batch is one transaction: each migration file commits
separately. A failure in migration 3 after migrations 1–2 of the missing set have
committed requires explicit migration resolution and recovery.

**Status: DEMONSTRATED for a single migration.**

## 3. Migration failure scenarios

| Failure point | Likely state | Required action |
|---|---|---|
| Before any DDL | Two production migrations remain; no new migration row | Correct the connection/permission issue and retry |
| During `20261222021706_aquaculture_cohort_operations` | That migration's transaction rolls back; previous migrations 1–2 remain | Inspect `_prisma_migrations`, fix, `migrate resolve --rolled-back`, retry |
| After migration 3 succeeds, during migration 4 | Migration 3 committed; migration 4 rolls back | Restore to pre-migration backup/restore point, or resolve the failed migration and continue only after application compatibility review |
| After migration 4 succeeds, during migration 5 | Migrations 3–4 committed; migration 5 rolls back | Same as above; assess whether 3–4 are safe to retain before retrying |
| All migrations succeed but verification fails | Schema and row checks disagree | Stop application traffic, investigate, restore from pre-migration backup if necessary |

## 4. Required recovery prerequisites before authorization

The following are **not currently established**:

1. A tested restore of the fresh logical backup into a disposable database — **BLOCKED
   on the age private identity**.
2. An independently verified Neon restore point or restore branch.
3. Confirmation that the Vercel runtime role remains non-DDL/restricted; the observed
   `rhema_prod` role has DDL-capable privileges and migrator membership.
4. `MIGRATION_DATABASE_URL` for the existing `db:deploy` script, or a reviewed
   `PRODUCTION_DATABASE_URL` deploy command.

Resolved:

- Fresh pre-migration backup: run `51675155351`.
- Production database identity: `round-mud-13038938` / `br-hidden-pine-amipdgav` /
  `rhema_farm_os`.
- Migration-role DDL/ownership: `rhema_prod` is a member of `rhema_migrator` and can
  assume ownership; `public` CREATE is granted.
- Backup object existence/retrieval: downloaded in run `51676100696`.

## 5. Classification

**Backup and recovery readiness: BLOCKED for authorizing production migration.**

The backup evidence is good enough to show a recent successful encrypted logical dump,
but not good enough to prove a practical, tested recovery path for the production database.
