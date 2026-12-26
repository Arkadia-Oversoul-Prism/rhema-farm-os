# Production execution plan

This is a proposed plan only. **Nothing in this document was executed against
production.** Every command that mutates production requires explicit human
authorization and a secret-managed production credential.

## 1. Required migration order

Apply exactly these three migrations, in this order:

```text
20261222021706_aquaculture_cohort_operations
20261224194724_historical_reconstruction_import
20261224204355_archive_source_locators
```

Do not use `prisma db push`. Do not mark a missing migration `--applied`. Do not
reorder the migrations to put the archive tables first; the repository order is the
deployment order.

## 2. Required identities

### Migration identity

Use a dedicated, secret-managed `MIGRATION_DATABASE_URL` that:

- Points to the **direct** Neon endpoint for production, not a transaction-pooler
  endpoint.
- Identifies database `rhema_farm_os`.
- Resolves to the production branch `br-hidden-pine-amipdgav` in project
  `round-mud-13038938`.
- Has `CREATE` on schema `public`, ownership or equivalent DDL rights on existing
  tables, and rights to create tables, indexes, enums, and foreign keys.
- Is not the application runtime identity if the runtime identity is intentionally
  restricted.

The repository's `npm run db:deploy` deliberately requires
`MIGRATION_DATABASE_URL`; it does not use the application `DATABASE_URL`.

### Application runtime identity

The Vercel runtime must continue using its separate `DATABASE_URL`. Do not replace it
with the migration credential. Before and after migration, verify that the runtime role
does not have unnecessary DDL ownership if the intended design is least privilege.

### Operator authorization

Require an authorized human release operator with:

- Access to the secret manager holding the direct production migration URL.
- Neon console/API access to verify the branch and create a restore point/branch.
- GitHub Actions permission to run the backup workflow.
- Vercel access to inspect environment-variable scope and deployment aliases.
- Authority to stop and recover production if verification fails.

## 3. Preflight checks (read-only)

Set the secret in the shell without echoing it:

```bash
export MIGRATION_DATABASE_URL='<direct production migration URL from secret manager>'
test -n "$MIGRATION_DATABASE_URL"
```

### 3.1 Verify repository and production code

```bash
git fetch origin
git rev-parse HEAD
git rev-parse origin/main
```

Expected: `HEAD` and `origin/main` are `d712da0983fbcf88e57458b9152c377129ddd235`
or a human-authorized later production commit. The migration set must still match this
audit; if main moved, redo the reconciliation before applying anything.

```bash
curl -fsS https://rhema-farm-os.vercel.app/api/health
curl -fsS https://rhema-farm-os.vercel.app/api/auth/providers
```

Expected: `200` health and credentials provider. If Auth.js returns `500`, stop; do not
change environment variables as part of this migration.

### 3.2 Verify the database target and migration history

```bash
psql "$MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 -c \
  "select current_database(), current_user, current_setting('server_version');"

psql "$MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 -c \
  "select migration_name, finished_at, rolled_back_at
     from _prisma_migrations
    order by started_at;"
```

Expected:

- Database: `rhema_farm_os`
- Two completed rows: `20261212000000_init`,
  `20261212010000_stock_movement_division`
- No extra completed, failed, or rolled-back row
- If actual production differs, stop and redo the reconciliation.

```bash
psql "$MIGRATION_DATABASE_URL" -XAtc \
  "select count(*) from pg_tables where schemaname='public';"
```

Expected before migration: **45**.

```bash
psql "$MIGRATION_DATABASE_URL" -XAtc \
  "select count(*) from information_schema.columns
    where table_schema='public'
      and table_name='AquacultureIncident'
      and column_name='cohortId';"
```

Expected before migration: **0**.

```bash
psql "$MIGRATION_DATABASE_URL" -XAtc \
  "select to_regclass('public.\"HistoricalImportBatch\"'),
          to_regclass('public.\"HistoricalReconstructionRecord\"');"
```

Expected before migration: both null.

```bash
npx prisma migrate status
```

Run with `DATABASE_URL="$MIGRATION_DATABASE_URL"` or through the repository script.
Expected: `5 migrations found`, three not yet applied, no failed migration. Stop if
Prisma reports a failed migration or unexplained pending count.

### 3.3 Check migration permissions

```bash
psql "$MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 -c \
  "select has_schema_privilege(current_user, 'public', 'CREATE') as can_create_schema,
          has_database_privilege(current_database(), 'CREATE') as can_create_database,
          current_user;"
```

Expected: `can_create_schema = true`; `can_create_database` may be true or false, but
schema creation is required. Also verify the role owns, or can alter, the existing
tables named in the missing migrations:

```bash
psql "$MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 -c \
  "select tablename, tableowner
     from pg_tables
    where schemaname='public'
      and tablename in ('AquacultureIncident','MortalityRecord','HistoricalImportItem','HistoricalReconstructionRecord')
    order by tablename;"
```

Stop if the migration role cannot alter these tables or cannot create schema objects.

### 3.4 Check for blocking work

```bash
psql "$MIGRATION_DATABASE_URL" -X -v ON_ERROR_STOP=1 -c \
  "select pid, usename, state, wait_event_type, wait_event,
          now() - xact_start as transaction_age
     from pg_stat_activity
    where datname = current_database()
      and xact_start is not null
    order by xact_start;"
```

Stop or reschedule if there is a long-running transaction or a lock that would make the
non-concurrent index creation unsafe.

### 3.5 Fresh backup and restore point

Before any DDL:

1. Run a fresh encrypted production backup:
   ```bash
   gh workflow run encrypted-dropbox-backup.yml
   gh run list --workflow=encrypted-dropbox-backup.yml --limit 3
   ```
   Wait for success and record the new backup name. Verify the new run's log contains
   `Encrypted PostgreSQL backup uploaded successfully.`

2. In the Neon console/API, record or create a restore point/branch immediately before
   migration. The restore point must cover the moment after the fresh backup and before
   DDL.

3. Restore-test the latest logical backup into a disposable database using the
   documented `pg_restore` path; verify it contains the two existing migrations and the
   45-table baseline. Do not restore into production.

Do not proceed if the backup did not succeed, the restore point is unavailable, or the
restore test failed.

## 4. Migration execution (authorized operator only)

Use the repository's canonical command so the migration URL is not confused with the
runtime URL:

```bash
export MIGRATION_DATABASE_URL='<direct production migration URL from secret manager>'
npm run db:deploy
```

This expands to:

```text
DATABASE_URL="$MIGRATION_DATABASE_URL" prisma migrate deploy
```

Expected output: exactly three migrations applied in order, and
`All migrations have been successfully applied.`

Do not run `prisma db push`. Do not run `prisma migrate dev` against production. Do not
create, approve, or execute an archive package.

## 5. Post-migration verification SQL

Run all of the following with the migration URL.

### 5.1 Migration ledger

```sql
select migration_name, finished_at, rolled_back_at
  from _prisma_migrations
 order by started_at;
```

Expected: five completed rows, no failed or rolled-back row.

```sql
select count(*) as unfinished
  from _prisma_migrations
 where finished_at is null;
```

Expected: `0`.

### 5.2 Table and object counts

```sql
select count(*) as public_tables
  from pg_tables
 where schemaname = 'public';
```

Expected: **53**.

```sql
select tablename
  from pg_tables
 where schemaname = 'public'
   and tablename in (
     'HistoricalImportBatch',
     'HistoricalImportItem',
     'HistoricalReconstructionRecord',
     'AquacultureCohortRecount',
     'AquacultureInspection',
     'AquacultureFeedingEvent',
     'AquacultureTreatment',
     '_AquacultureIncidentToMedia'
   )
 order by tablename;
```

Expected: all eight rows.

```sql
select count(*) as archive_rows
  from "HistoricalImportBatch";
```

Expected: **0**. No archive package is imported by the migration.

### 5.3 Columns and indexes

```sql
select table_name, column_name, is_nullable
  from information_schema.columns
 where table_schema = 'public'
   and (
     (table_name = 'AquacultureIncident' and column_name = 'cohortId')
     or (table_name = 'MortalityRecord' and column_name = 'inspectionId')
     or (table_name in ('HistoricalImportItem','HistoricalReconstructionRecord')
         and column_name in ('sourceFile','sourceRow','sourceLine','sourceRowHash'))
   )
 order by table_name, column_name;
```

Expected: `cohortId` and `inspectionId` present and nullable; source locators present.

```sql
select tablename, indexname
  from pg_indexes
 where schemaname = 'public'
   and tablename in (
     'AquacultureCohortRecount',
     'AquacultureInspection',
     'AquacultureFeedingEvent',
     'AquacultureTreatment',
     'AquacultureIncident',
     'MortalityRecord',
     'HistoricalImportBatch',
     'HistoricalImportItem',
     'HistoricalReconstructionRecord'
   )
 order by tablename, indexname;
```

Expected: the idempotency unique indexes, operation lookup indexes, archive source
locator indexes, and existing pkey/FK indexes are present.

```sql
select conname, convalidated
  from pg_constraint
 where conrelid in (
   '"AquacultureIncident"'::regclass,
   '"MortalityRecord"'::regclass,
   '"AquacultureCohortRecount"'::regclass,
   '"AquacultureInspection"'::regclass,
   '"AquacultureFeedingEvent"'::regclass,
   '"AquacultureTreatment"'::regclass,
   '"HistoricalImportItem"'::regclass,
   '"HistoricalReconstructionRecord"'::regclass,
   '"_AquacultureIncidentToMedia"'::regclass
 )
 and contype = 'f'
 order by conname;
```

Expected: all FKs present and `convalidated = true`.

### 5.4 Existing-data preservation

Run the exact pre-migration row-count query for every table before migration and repeat
it afterward. The counts must match for all pre-existing tables. At minimum verify:

```sql
select
  (select count(*) from "AquacultureUnit") as units,
  (select count(*) from "AquacultureCycle") as cycles,
  (select count(*) from "FishCohort") as cohorts,
  (select count(*) from "AquacultureIncident") as incidents,
  (select count(*) from "MortalityRecord") as mortalities,
  (select count(*) from "AquacultureObservation") as observations,
  (select count(*) from "User") as users;
```

Existing incidents must have `cohortId IS NULL` unless an operator has explicitly linked
them after migration:

```sql
select id, "cohortId"
  from "AquacultureIncident"
 order by "createdAt"
 limit 20;
```

Existing mortality rows must have `inspectionId IS NULL` unless subsequently linked:

```sql
select id, "inspectionId"
  from "MortalityRecord"
 order by "occurredAt"
 limit 20;
```

### 5.5 Prisma verification

```bash
export DATABASE_URL="$MIGRATION_DATABASE_URL"
npx prisma migrate status
npx prisma migrate diff \
  --from-url "$MIGRATION_DATABASE_URL" \
  --to-schema-datamodel prisma/schema.prisma \
  --exit-code
```

Expected:

- `Database schema is up to date!`
- `No difference detected.`
- `--exit-code` returns `0`

## 6. Application smoke tests

Run these after the migration, using a human-authorized production admin/session. Do not
create, approve, or execute an archive package.

| Check | Expected |
|---|---|
| `GET /api/health` | `200` and current timestamp |
| `GET /login` | `200`, login page |
| `GET /api/auth/session` unauth | `200`, `null` |
| `GET /api/auth/providers` | `200`, credentials provider |
| `GET /archive` unauth | `307` to `/login` |
| `GET /api/archive/packages` unauth | `401 {"error":"Sign in is required."}` |
| Authenticated `/operations/aquaculture` | `200`; no `AquacultureIncident.cohortId` error |
| Authenticated `/api/aquaculture/units?divisionId=...` | `200` |
| Authenticated `/archive` | `200`, empty archive package list |
| Authenticated `/api/archive/packages` | `200`, no unexpected archive records |
| Existing incident page/history | Loads; existing unit-level incidents remain visible |

The archive should show an empty state until an authorized human previews, approves, and
executes the reconstruction package. Migration alone must not create archive rows.

## 7. Stop conditions

Stop and recover/seek human authorization if any of the following occurs:

- The production database is not `rhema_farm_os` on the expected Neon branch.
- `_prisma_migrations` does not contain exactly the two expected rows before migration.
- `prisma migrate status` reports a failed migration or a different pending set.
- The migration role lacks `CREATE`/`ALTER`/ownership rights.
- A long-running transaction or lock makes the non-concurrent index creation unsafe.
- No fresh successful backup and verified restore point exist.
- The restore test into a disposable database fails.
- `npm run db:deploy` returns a non-zero exit or `P3018`/`P3009`.
- Table count is not 53 after migration.
- Any pre-existing table row count changes.
- Any existing incident/mortality row is rewritten rather than left null in the new
  nullable column.
- Auth or archive smoke tests return `500` or leak a schema error.
- Any unexpected migration, table, index, or archive row appears.

## 8. Failure recovery

1. Do not rerun `migrate deploy` blindly.
2. Inspect `_prisma_migrations` and the migration logs.
3. If the failed migration is still open, use the documented Prisma resolution only
   after confirming the failed migration transaction rolled back:

   ```bash
   DATABASE_URL="$MIGRATION_DATABASE_URL" npx prisma migrate resolve \
     --rolled-back <failed-migration-name> \
     --schema prisma/schema.prisma
   ```

   `prisma migrate resolve --applied` must not be used to hide an un-applied migration.

4. If earlier migrations in the batch committed and a later one failed, compare the
   table/row state against the pre-migration snapshot. Choose explicitly between:
   - a controlled forward continuation after human review, or
   - a Neon restore point/branch restore or logical backup restore.
5. Do not claim rollback is safe merely because one migration was transactional. The
   three migration files are separate transactions.
6. After any recovery, repeat the preflight identity checks and post-migration
   verification before reopening application writes.

## 9. Release coupling

The production Vercel application is already running current main `d712da0`; this
recovery is a database migration alignment, not a new application deployment. Do not
redeploy or roll back production as part of this migration unless a separate authorized
release decision requires it. Migration and application deployment must be coordinated
so the archive routes are not exercised while the schema is missing.
