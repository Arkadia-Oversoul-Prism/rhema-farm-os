# Migration reconciliation

Audit timestamp: 2026-12-24T22:12:00Z
Repository base: `d712da0983fbcf88e57458b9152c377129ddd235`

## 1. Source of truth

The repository migration chain on current main is:

```text
prisma/migrations/
  20261212000000_init/
  20261212010000_stock_movement_division/
  20261222021706_aquaculture_cohort_operations/
  20261224194724_historical_reconstruction_import/
  20261224204355_archive_source_locators/
  migration_lock.toml
```

`prisma/schema.prisma` is the current application model. The expected schema was also
generated from the complete migration chain in a disposable shadow database; the diff
against the Prisma schema was empty.

## 2. Reconciliation matrix

“Production observed” is now a live read-only check, not a task-owner report. GitHub
Actions run `51675803823` read `_prisma_migrations` and the live schema with
`default_transaction_read_only = on`; it confirmed exactly the two rows below and 45
public tables.

| Migration | In repository | Recorded in production | Schema effects present | Status |
|---|---|---|---|---|
| `20261212000000_init` | Yes | Yes, finished | Yes | APPLIED |
| `20261212010000_stock_movement_division` | Yes | Yes, finished | Yes | APPLIED |
| `20261222021706_aquaculture_cohort_operations` | Yes | No | Absent live; reproduced absent on baseline | **MISSING — BLOCKING** |
| `20261224194724_historical_reconstruction_import` | Yes | No | Absent live; reproduced absent on baseline | **MISSING — BLOCKING** |
| `20261224204355_archive_source_locators` | Yes | No | Absent live; reproduced absent on baseline | **MISSING — BLOCKING** |

No migration name is inferred or invented. The missing set is exactly the three names
above, in repository timestamp order.

## 3. Exact schema effects of the missing migrations

### `20261222021706_aquaculture_cohort_operations`

This is not only an archive migration. It supplies the missing aquaculture operations
schema that current application code already expects.

- Creates enum `RecountMethod` (`VERIFIED_COUNT`, `ESTIMATED_COUNT`).
- Creates enum `FeedingStatus` (`FED`, `PARTIAL`, `NOT_FED`).
- Adds nullable `AquacultureIncident.cohortId` and FK to `FishCohort`
  (`ON DELETE SET NULL`).
- Adds nullable `MortalityRecord.inspectionId` and FK to `AquacultureInspection`
  (`ON DELETE SET NULL`).
- Creates `AquacultureCohortRecount`, `AquacultureInspection`,
  `AquacultureFeedingEvent`, and `AquacultureTreatment`.
- Creates `_AquacultureIncidentToMedia`, the Prisma implicit many-to-many join table
  between incidents and media.
- Adds idempotency uniqueness indexes on recount, inspection, feeding, and treatment.
- Adds operational lookup indexes, including `AquacultureIncident(cohortId, startedAt)`
  and `MortalityRecord(inspectionId)`.
- Adds FKs for all new operational tables and the media join table.

### `20261224194724_historical_reconstruction_import`

- Creates enums `HistoricalImportStatus` and `HistoricalImportClassification`.
- Creates `HistoricalImportBatch`, `HistoricalImportItem`, and
  `HistoricalReconstructionRecord`.
- Adds unique batch checksum, unique `(batchId, reconId)`, unique
  `HistoricalReconstructionRecord.importKey`, and supporting status/dataset/classification
  indexes.
- Adds batch FKs: inventory items cascade; archive records restrict deletion.

### `20261224204355_archive_source_locators`

- Adds nullable `sourceFile`, `sourceRow`, `sourceLine`, and `sourceRowHash` to
  `HistoricalImportItem` and `HistoricalReconstructionRecord`.
- Adds nullable `importedById` to `HistoricalReconstructionRecord`.
- Adds batch/dataset and source-file/source-row indexes.

## 4. Drift findings

| Finding | Evidence | Classification |
|---|---|---|
| Production is two migrations behind main | Reported `_prisma_migrations`; baseline reproduction | Critical schema drift |
| `AquacultureIncident.cohortId` missing | Reported; local query on baseline returns Prisma `P2022` with the exact production message | Critical operational compatibility break |
| Archive tables missing | Reported; local queries on baseline return `P2021` for `HistoricalImportBatch` and `HistoricalReconstructionRecord` | Archive unavailable |
| `MortalityRecord.inspectionId` missing | Reported; migration 3 not applied | Operational compatibility break |
| Aquaculture operations tables missing | Reported; migration 3 not applied | Operational compatibility break |
| Production table count expected 45, main expectation 53 | Disposable two-migration baseline = 45; full chain = 53 | Consistent with missing three migrations |
| No destructive migration found | SQL review | No data-loss operation in the missing set |

The mismatch is not a partial application of migrations 3–5. It is an **absence** of all
three migrations. If production truly has only the two reported rows, there is no
partially-applied migration object to repair; the missing migrations must be applied.

## 5. Partial, failed, and rollback state

- Live `_prisma_migrations` rows, checksums, `finished_at`, `rolled_back_at`, and logs
  could not be read; this remains **UNVERIFIED**.
- On the disposable baseline, `_prisma_migrations` contained exactly the first two
  completed migrations before the recovery run.
- A deliberate failure probe was run in a separate disposable database. A migration that
  created `TxProbe` and then executed `SELECT 1/0` failed with Prisma `P3018`; the
  `TxProbe` table was absent afterward, while a failed `_prisma_migrations` row was
  recorded. This demonstrates that PostgreSQL DDL in these Prisma migrations rolls back
  with the transaction.
- A failed migration therefore requires an explicit
  `prisma migrate resolve --rolled-back <migration>` after inspecting the failure; it
  must not be marked `--applied`.

## 6. Disposable baseline recovery result

A disposable local PostgreSQL database was created with only migrations 1–2, then seeded
with representative existing records:

- 5 divisions
- 2 users
- 1 aquaculture unit
- 1 cycle
- 1 cohort
- 1 existing incident without a cohort
- 1 existing mortality record
- 1 existing observation linked to the cohort

`prisma migrate status` reported exactly three pending migrations. `prisma migrate deploy`
applied them in repository order and reported success.

Post-migration verification:

| Check | Result |
|---|---|
| `_prisma_migrations` rows | 5 completed; no rolled-back rows |
| Public table count | 53 |
| Historical tables | 3 present |
| New aquaculture operations tables | 4 present |
| `AquacultureIncident.cohortId` | Present, nullable |
| `MortalityRecord.inspectionId` | Present, nullable |
| Source locator columns | Present on both staging and archive tables |
| Existing row counts | Unchanged: 1 unit, 1 cycle, 1 cohort, 1 incident, 1 mortality, 1 observation |
| Existing incident/cohort link | Existing incident has `cohortId = NULL` |
| Existing mortality/inspection link | Existing mortality has `inspectionId = NULL` |
| `prisma migrate status` | `Database schema is up to date!` |
| `prisma migrate diff` from live DB to schema | `No difference detected` |
| `prisma migrate diff` from migration chain to schema | `No difference detected` |
| `prisma validate` | Schema valid |

The existing rows were not rewritten, deleted, or backfilled. The new nullable columns
remain null on pre-existing records.

## 7. Application compatibility

- A query for `AquacultureIncident.cohortId` against the two-migration baseline failed
  with Prisma `P2022`: `The column 'AquacultureIncident.cohortId' does not exist in the
  current database.` This reproduces the reported production error exactly.
- A query for the archive tables against the same baseline failed with Prisma `P2021`:
  `The table 'public.HistoricalImportBatch' does not exist in the current database.`
- A full `npm run test:e2e` run against a freshly migrated disposable database passed
  **15/15**, including the aquaculture cohort operations and archive workflow. This
  verifies application compatibility after the complete migration chain.
- The build at current main passed (`npm run build`, exit 0).

## 8. Risk notes for the missing migrations

- All three migrations are additive. There is no `DROP`, `TRUNCATE`, destructive type
  change, or non-null column added to an existing populated table.
- `AquacultureIncident.cohortId` and `MortalityRecord.inspectionId` are nullable; existing
  rows are valid without backfill.
- New tables and their indexes are empty at creation time on production (the tables do
  not exist yet), so the new-table index work is low risk.
- `CREATE INDEX` is not `CONCURRENTLY`. The index on `AquacultureIncident(cohortId,
  startedAt)` and `MortalityRecord(inspectionId)` will briefly take table locks and scan
  existing rows. Production row counts are not available; this is a lock-duration risk,
  not a data-loss risk.
- Adding the two FKs validates existing `AquacultureIncident` and `MortalityRecord` rows.
  The new columns are null, so validation should not fail, but PostgreSQL still scans
  the tables and takes locks.
- The migrations do not backfill data and do not write operational records.
- Prisma applies each migration in a transaction on PostgreSQL in the observed version;
  the failure probe confirmed DDL rollback. The complete `migrate deploy` itself is not a
  single transaction across all three files: each migration is its own transaction, so
  migrations 1 and 2 of the missing set could be committed before a failure in migration 3.
  Recovery must therefore use migration resolution plus a verified backup/restore point,
  not an assumption that the whole batch is one rollback unit.

## 9. Conclusion

The missing set is exactly:

```text
20261222021706_aquaculture_cohort_operations
20261224194724_historical_reconstruction_import
20261224204355_archive_source_locators
```

Applying them in that order to a disposable two-migration baseline produced the full
schema, preserved existing records, and passed application E2E tests. Live production
`_prisma_migrations` and schema verification are complete (run `51675803823`). The
remaining production blocker is recovery proof, not migration reconciliation.
