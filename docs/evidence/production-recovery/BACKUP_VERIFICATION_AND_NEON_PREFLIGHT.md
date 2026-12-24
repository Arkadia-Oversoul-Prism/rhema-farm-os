# Backup verification and live Neon preflight

Executed: 2026-12-24T22:05Z–22:12Z
Scope: read-only production inspection and a fresh logical backup. No production mutation.
Decision: **live Neon identity and privileges verified; backup object verified; restore drill still blocked**

## 1. Fresh production backup

Triggered the existing `encrypted-dropbox-backup` workflow on `main`:

- Run: `51675155351`
- Trigger: `workflow_dispatch`
- Result: success, 27 seconds
- Backup object: `rhema-farm-os-postgres-20261224T220523Z.tar.gz.age`
- Log evidence: `pg_dump --format=custom --no-owner --no-privileges`,
  `pg_restore --list`, SHA-256 generation, `age` encryption, and
  `Encrypted PostgreSQL backup uploaded successfully.`

This is a fresh backup, not a replacement for the scheduled `20261224T085628Z`
backup. Both are encrypted before upload.

## 2. Backup object retrieval

A disposable restore-drill workflow (`backup-restore-drill`, run
`51676100696`) downloaded the fresh object from the Dropbox App Folder using
the existing repository Dropbox credentials.

- Object exists and was retrieved successfully.
- Encrypted size: `25003` bytes.
- Encrypted SHA-256: `edac47dfd33f3d70991123e9ae7099d4ae06e6a693f79e6a876908cdaaecf6d6`
- No decrypted content, row data, or credentials were written to logs.

The download succeeded, then the drill stopped because no age private identity
is configured in repository secrets. The run message is:

`Backup object downloaded, but no age identity secret is configured; decryption/restore cannot proceed.`

Neither `BACKUP_AGE_IDENTITY` nor `AGE_IDENTITY` is present. A follow-up run
`51678074572` also checked `AGE_PRIVATE_KEY`, `BACKUP_AGE_PRIVATE_KEY`, and
`BACKUP_AGE_KEY`; none is configured. The age identity is not available in the
workspace either, so the backup cannot be decrypted or restored from this
environment.

## 2a. Additional local backup object

A local copy of an older scheduled backup was added to the workspace:

- File: `rhema-farm-os-postgres-20261222T021857Z.tar.gz.age`
- Size: `25002` bytes
- SHA-256: `74849fda9d6f70cd47738d3e692bc7b7213fa9c85ac8fba4e2e320ce25101162`
- Header: `age-encryption.org/v1`

It is a valid age-encrypted container, but it cannot be decrypted without the
matching private identity. It is not committed to the repository. The fresh
`20261224T220523Z` object remains the preferred restore candidate.

## 3. Live Neon preflight

A read-only workflow (`production-preflight-readonly`, run `51675803823`)
connected with the existing production and backup credentials. Every session
executed `SET default_transaction_read_only = on`; both
`transaction_read_only` checks returned `on`.

Both `BACKUP_DATABASE_URL` and `PRODUCTION_DATABASE_URL` resolved to the same
database and role:

| Field | Value |
|---|---|
| Database | `rhema_farm_os` |
| Current role | `rhema_prod` |
| Neon project | `round-mud-13038938` |
| Neon branch | `br-hidden-pine-amipdgav` |
| Endpoint | `ep-sweet-cloud-amgue69a` |
| Server | PostgreSQL 16.16 |

### Migration ledger

```text
migration|20261212000000_init|t|f|f
migration|20261212010000_stock_movement_division|t|f|f
migration_summary|2|0|0
```

Both recorded migrations are finished; none is rolled back. Migrations 3–5 are
absent from `_prisma_migrations`.

### Schema

```text
public_tables|45
object||||||||
cohort_column|0
inspection_column|0
locator_columns|0
```

`object` is the eight `to_regclass` probes for `HistoricalImportBatch`,
`HistoricalImportItem`, `HistoricalReconstructionRecord`,
`AquacultureCohortRecount`, `AquacultureInspection`,
`AquacultureFeedingEvent`, `AquacultureTreatment`, and
`_AquacultureIncidentToMedia`; all eight are null. The expected column and
locator probes are zero.

### Role and privileges

```text
privileges|t|t|t
role_attributes|rhema_prod|f|t|t|t
table_privileges|t|t|t|t
schema_owner|public|pg_database_owner
owners|AquacultureIncident|rhema_migrator
owners|MortalityRecord|rhema_migrator
owner_membership|AquacultureIncident|rhema_migrator|t
owner_membership|MortalityRecord|rhema_migrator|t
```

- `rhema_prod` is not superuser, but has `CREATEDB` and `CREATEROLE`.
- It has `USAGE` and `CREATE` on schema `public`.
- It has `SELECT`/`UPDATE` on the existing aquaculture tables.
- It is a member of `rhema_migrator`, the owner of those tables, so it can
  assume the owner role for DDL.
- `public` is owned by `pg_database_owner`.

### Role inventory (run `51677370231`)

A follow-up read-only preflight added role and activity inspection:

```text
role_inventory|rhema_app|f|f|f|t
role_inventory|rhema_backup|f|f|f|t
role_inventory|rhema_migrator|f|f|f|t
role_inventory|rhema_prod|f|t|t|t
membership|rhema_prod|neon_superuser
membership|rhema_prod|rhema_app
membership|rhema_prod|rhema_backup
membership|rhema_prod|rhema_migrator
activity|rhema_prod|psql|active|1
app_role_privileges|t|t|f|t|t|t|t
backup_role_privileges|t|t|f
migration_role_privileges|t|t|t|t|t
```

`rhema_app` has no DDL; `rhema_backup` is SELECT-only; `rhema_migrator` owns
the tables and has schema CREATE. `rhema_prod` is over-privileged. No Vercel
application connection was observed, so the runtime identity remains
unconfirmed. The separation design and disposable command validation are in
`MIGRATION_CREDENTIAL_SEPARATION.md`.

`MIGRATION_DATABASE_URL` is **not configured** in repository Actions secrets.
The existing `db:deploy` script requires it. A production deploy command must
either provide `MIGRATION_DATABASE_URL` or use `PRODUCTION_DATABASE_URL`
explicitly after confirming the role is acceptable for the migration.

### Existing operational counts

```text
table_counts|2|0|0|0|0|0|2
```

This is 2 aquaculture units, 0 cycles, 0 cohorts, 0 incidents, 0 mortality
records, 0 observations, and 2 users. It is consistent with the prior reported
production state and does not establish that no fish are physically present.

## 4. Conclusion

Verified:

- Live production is the expected Neon project, branch, endpoint, and database.
- The live migration ledger contains exactly migrations 1–2.
- The live schema has 45 public tables and lacks all migration 3–5 objects.
- The production role can create schema objects and assume the migration owner.
- A fresh encrypted backup was created and the object is retrievable.
- The retrieved object has a stable size and SHA-256.

Still blocked:

- No age private identity is available, so decryption and restore have not run.
- The disposable restore target has not been populated or queried.
- No Neon restore point/PITR evidence has been obtained.
- `MIGRATION_DATABASE_URL` is not configured for the existing deploy script.
- The Vercel runtime identity is not confirmed; the disposable migration-role
  design is validated, but production separation is not applied.

No production migration is authorized by this evidence. The next action is to
supply the protected age identity (or perform the restore drill locally with it)
and repeat the restore into a disposable PostgreSQL 16 database. After that,
the migration runbook can be exercised against the verified live target.
