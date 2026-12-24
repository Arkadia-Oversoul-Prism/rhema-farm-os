# Historical reconstruction recovery and import readiness

Status: **BLOCKED — source package not present in any resource available to this workspace.**

No historical record has been imported, mapped, or invented. The 79 records Praise
reported cannot be accounted for until the Phase 2 files are supplied.

## Expected source package

| # | Expected file | Purpose |
|---:|---|---|
| 1 | `RECON_01_batches_hatch_cycles.csv` | Batches, hatch and cycle history |
| 2 | `RECON_02_farm_operational_events.csv` | Operational event timeline |
| 3 | `RECON_03_pond_infrastructure_inventory.csv` | Pond and infrastructure inventory |
| 4 | `RECON_04_water_quality_observations.csv` | Water-quality observations |
| 5 | `RECON_05_feeding_records.csv` | Feeding history |
| 6 | `RECON_06_mortality_health_incidents.csv` | Mortality, health and incidents |
| 7 | `RECON_07_treatments_interventions.csv` | Treatments and interventions |
| 8 | `RECON_08_feed_purchases_expenditure.csv` | Feed purchases and expenditure |
| 9 | `RECON_09_harvests_and_sales.csv` | Harvests and sales |
| 10 | `RECON_10_reconciliation_register.csv` | Reconciliation status |
| 11 | `RECON_11_relationship_map.csv` | Cross-record relationships |
| 12 | `RECON_12_data_dictionary.csv` | Field definitions and source tags |
| 13 | `PHASE2_REPORT.md` | Method, provenance and uncertainty narrative |
| 14 | `RECON_IMPORT_SAFETY_MAP.csv` | Safety classification for import |

## Search performed (read-only)

| Location | Method | Result |
|---|---|---|
| Repository working tree | `git ls-files` filtered for `RECON`/`PHASE2` | No matches |
| Repository history (all branches) | `git log --all --name-only` filtered | No matches |
| Workspace, `/root`, `/home`, `/tmp`, `/mnt`, `/data`, `/opt` | `find` for `RECON_*.csv`, `PHASE2_REPORT.md`, `RECON_IMPORT_SAFETY_MAP.csv` | No matches |
| Repository text | `grep -rilE 'RECON_0|79 reconstructed|PHASE2_REPORT'` excluding build/vendor dirs | No matches |
| GitHub code search | `search/code q=RECON_01 repo:Arkadia-Oversoul-Prism/rhema-farm-os` | `total_count = 0` |
| GitHub issues and pull requests | issue/PR search for `RECON`, `reconstruct`, `Dropbox` | No matching items |
| GitHub Actions artifacts | `actions/artifacts` | Empty |
| GitHub releases | `releases` | None |
| Dropbox | No Dropbox credential, CLI session or API token is present in this environment; the backup workflow uses GitHub Actions secrets that are not exposed to this workspace | **Not accessible** |

The previous Phase 2 output folder is not mounted here and no path to it is recorded in
the repository.

## Record accounting

| Metric | Value |
|---|---:|
| Records reported by Praise | 79 |
| Records recovered | 0 |
| Records mapped | 0 |
| Records unaccounted for | 79 |

`RECON_IMPORT_MAPPING.csv`, `RECON_IMPORT_EXCEPTIONS.csv` and `RECON_IMPORT_SUMMARY.md`
have deliberately **not** been generated. Producing them without the source files would
mean inventing records, dates, quantities or provenance, which is prohibited.

## Current schema readiness

Verified against `prisma/schema.prisma` in `main` (`2b59cd6`):

| Historical need | Current support | Finding |
|---|---|---|
| Historical/closed cycles | `AquacultureCycle.status` (`PLANNED`, `ACTIVE`, `COMPLETED`, `ABORTED`) and `endedAt` | Representable |
| Active vs historical stock | `FishCohort.quantity` and `currentQuantity` are non-null `Int` | Historical balances can be stored, but uncertainty is not representable |
| Estimated vs verified stock | `AquacultureCohortRecount.method` is `VERIFIED_COUNT` or `ESTIMATED_COUNT` | Estimates can be appended as recounts, but a cohort still requires an exact quantity |
| Unknown stock | No nullable quantity or stock-basis field | **Cannot be represented safely; unknown cannot be stored as zero** |
| Zero mortality | `AquacultureInspection.mortalityCount = 0` | Supported explicitly |
| Water observations | Numeric fields nullable, but units are implicit | Unsafe when the source does not state units |
| Feeding | `quantity`, `quantityUnit`, `status` | Supported, including `NOT_FED` with reason |
| Treatments | Explicit dose and concentration units; optional incident link | Supported |
| Incidents | Optional `cohortId`; media evidence | Supported |
| Source provenance | No source tag, source reference, confidence or reconciliation fields on operational records | **Missing** |
| Idempotent import | Per-record `idempotencyKey` on recount/inspection/feeding/treatment | Partial; no package-level import batch |

### Smallest proposed migration (not applied)

Only when the files arrive:

1. `HistoricalImportBatch` — `id`, `sourcePackage`, `sourceChecksum`, `status`
   (`PREVIEWED`, `APPROVED`, `EXECUTED`, `REJECTED`), `approvedById`, `executedById`,
   `counts` JSON, `createdAt`, `approvedAt`, `executedAt`.
2. `HistoricalImportRecord` — `id`, `batchId`, `entityType`, `entityId`,
   `sourceTag`, `sourceRef`, `confidence`, `reconciliationStatus`, `missingFields` JSON,
   `conflicts` JSON, `transformation` JSON, `importKey` unique.
3. `FishCohort.stockBasis` — enum `VERIFIED`, `ESTIMATED`, `UNKNOWN`, default
   `VERIFIED`. This preserves uncertainty without making existing quantities nullable.
   An `UNKNOWN` cohort may be created only after a human confirms a quantity.

Reason: adding provenance fields to every operational table would be invasive. A linked
import ledger preserves provenance once and keeps operational tables unchanged.

## Required human actions

1. Supply the 14 files above, with their original bytes, from the Phase 2 output.
   A Dropbox shared link is acceptable if it is accessible without embedding credentials
   in the repository.
2. State the meaning of every source tag (`[P]`, `[N]`, `[Ph]`, `[D]`, `[R]`, `[U]`),
   the confidence scale and the reconciliation-status values.
3. Name the authorized human approver for historical imports and the approval policy.
4. Provide a least-privilege, read-only observation path for the Neon production branch
   if production verification is required. Do not place credentials in chat or commits.
5. Confirm the unit conventions for historical water-quality values before mapping.

## Current safe next step

Recover the files first. Do not enter historical values by hand from memory or from the
brief. Independent software fixes (historical visibility and connection identity) are
delivered separately in this branch.

## Data-to-UI chain: what is verifiable now

| Stage | Status | Evidence |
|---|---|---|
| Recovered source record | **Blocked** | Source files absent (search table above) |
| Provenance-preserving mapping | **Blocked** | No rows to map; mapping artifacts intentionally not fabricated |
| Import preview | **Not implemented** | Depends on recovered files and an agreed source schema |
| Human approval | **Not implemented** | Approver and policy not named |
| Authenticated application write | Existing authorised service paths | `tests/atomicity/audit.test.ts`, `tests/e2e/workflows.test.mjs` |
| Database persistence | Verified in the disposable test database | E2E tests K and M create and read records |
| Aquaculture service query | Verified | `tests/unit/aquaculture-visibility.test.ts`, E2E test M |
| UI display | Verified | E2E test M |

E2E test M proves that a persisted historical cycle and cohort are returned by the
service, rendered under **Historical / planned cycles**, excluded from the active fish
total, labelled **not current stock**, and not offered as write targets. It does not
prove import approval, because that stage cannot be built without the source package.

## Production safety

No production database was contacted or written to. The only database used for tests was
the disposable local `rhema_farm_os_test` database. No migration was applied to
production. No deployment was performed.
