# Historical reconstruction recovery and governed import

Status: **RESOLVED — the Phase 2 package was supplied on 2026-12-24.**

All 79 reconstructed records are accounted for. None has been promoted into an
operational table. The governed import archives every record with its provenance,
confidence, reconciliation status, missing fields and conflicts intact.

## Source package

The package was supplied as `Recon.zip`. It contains 12 CSVs and `PHASE2_REPORT.md` (13 files).
The raw files are not committed.

- Package SHA-256: `fa958ecb4e55fb97997866b25fdfaf702d0d1df181b8a1707556d4586e758653`
- Files: 13 (12 `RECON_*` CSVs plus `PHASE2_REPORT.md`)
- Records: 79
- Unique reconstruction IDs: 79
- Operational records eligible for immediate import: 0
- Records eligible for the historical reconstruction archive: 79
- Records with personal financial details redacted: 2

`RECON_IMPORT_SAFETY_MAP.csv` was not present. The importer derives classification from
the `source_class`, quantity status, date precision, missing information and
reconciliation fields in the supplied files, with explicit overrides for the known
conflict and non-fact records.

## Record accounting

| Metric | Value |
|---|---:|
| Records reported by Praise | 79 |
| Records recovered | 79 |
| Records mapped | 79 |
| Records unaccounted for | 0 |
| Records written to operational tables | 0 |
| Records archived with provenance | 79 |

The mapping artifacts are generated from the supplied files:

- `docs/recon/RECON_IMPORT_MAPPING.csv` — one row per record, with destination,
  classification, missing fields, conflicts, confidence and reason.
- `docs/recon/RECON_IMPORT_EXCEPTIONS.csv` — every record that needs human review,
  confirmation or a schema decision.
- `docs/recon/RECON_IMPORT_SUMMARY.md` — counts, source-file checksums and decisions.

They are reproducible with:

```bash
npm run recon:map -- <directory containing RECON_*.csv and PHASE2_REPORT.md>
```

The script writes metadata only. It never writes raw source rows into the repository.

## Personal loan information

Two records (`EVT-009` and `EXP-005`) mention personal financing. Their classification and
existence are preserved, but their descriptions, notes, item names and stated references
are replaced with a redaction marker before storage. No personal loan information is
stored in `HistoricalImportItem` or `HistoricalReconstructionRecord`, returned by the
archive API, or rendered in the operator UI. The mapping register records the redaction.

## Why the package is archive-only

The Phase 2 report states that the package is a reconstruction, not a set of original
records. The data also cannot be placed safely into operational tables:

- No record has a confirmed aquaculture unit, pond, cycle or cohort.
- 65 source records have no quantity or an unknown quantity. Some quantities are ranges.
- Hatch 1.6 and hatch 1.7 have no initial fry count.
- Treatments have unknown doses, concentrations, routes or durations.
- Feed purchases have unknown bag sizes and purchase amounts.
- Sales have unknown buyers and prices.
- Several records preserve competing values and attribution conflicts.
- The farm-name and role conflicts (for example Preeminent vs Rhema, and Praise's role)
  are preserved, not resolved.

Importing these as operational records would require inventing units, quantities,
linkages or historical facts. The system therefore archives them and exposes them to
authorized operators as **not current stock**.

## Classification rules

| Classification | Count | Reason |
|---|---:|---|
| `REQUIRES_MISSING_INFORMATION` | 39 | Operational record lacks a unit, pond, cycle, cohort or a core value. Archive only until supplied. |
| `NOT_AN_OPERATIONAL_FACT` | 15 | A plan, target, recommendation, inference or calculation, not an event that occurred. |
| `REFERENCE_ONLY` | 11 | Infrastructure, identity or background reference. Not a dated operational event. |
| `UNSUPPORTED_BY_CURRENT_SCHEMA` | 6 | A range estimate or missing unit cannot be represented without inventing a value. |
| `CONFLICT_REQUIRES_HUMAN_REVIEW` | 4 | Competing values or attribution conflicts need a human decision. |
| `IMPORTABLE_AFTER_CONFIRMATION` | 4 | A precise event or value whose only missing piece is operational linkage. Still not imported. |

Per-record reasons, missing fields and conflicts are in
`docs/recon/RECON_IMPORT_MAPPING.csv`. The exceptions register lists the 75 records that
need confirmation or review.

## Implemented schema

Migration: `prisma/migrations/20261224194724_historical_reconstruction_import`.

- `HistoricalImportBatch` — package name, SHA-256 checksum, status
  (`PREVIEWED`, `APPROVED`, `EXECUTED`, `REJECTED`), record counts, classification
  counts, creator, approver, executor and timestamps.
- `HistoricalImportItem` — one staged row per source record. It preserves the full source
  row as JSON, plus dataset, record type, source class, confidence, reconciliation
  status, missing fields and conflicts.
- `HistoricalReconstructionRecord` — one immutable archive row per executed record. It
  preserves the same provenance and adds `importKey` (unique), `promotedEntityType`,
  `promotedEntityId` and `promotedAt`. Promotion is not implemented; the fields exist so
  a future governed promotion can be audited.

The migration is additive. It creates two enums and three tables with foreign keys and
indexes. It does not alter or drop existing columns.

## Import workflow

1. **Preview** (`ops:write`): upload the 13 files. The server validates the package
   checksum, the 19-column layout and the 79-record count. It writes a batch and 79
   staging items. It does not write operational tables.
2. **Approve** (`user:manage`, ADMIN): records the approver and moves the batch to
   `APPROVED`.
3. **Execute** (`user:manage`, ADMIN): creates the 79 archive rows and marks the batch
   `EXECUTED`.

The same package checksum cannot be previewed twice. Re-preview returns the existing
batch. Re-execution is idempotent and reports `alreadyExecuted`. Execution requires
`APPROVED`; it cannot be reached directly from preview.

Each step writes an audit event in the same transaction:
`historical_import.preview`, `historical_import.approve`, `historical_import.execute`.

## Interface

- `/admin/historical-import` — ADMIN-only preview, review, approval and execution.
  It shows package checksum, source-file hashes, classification counts, every staged
  record, and the batch history.
- `/operations/aquaculture` — authorized operators see a **Historical reconstruction**
  section with the archived records, their source, confidence and classification, each
  labelled **not current stock**. The section does not alter active fish totals or offer
  the records as write targets.
- API routes under `/api/historical-import` provide the same workflow for scripts and
  tests. Authorization is enforced by the service, not by the route.

## Data-to-UI chain

| Stage | Status | Evidence |
|---|---|---|
| Recovered source record | Complete | 13 files, 79 records, checksum `fa958ecb…` |
| Provenance-preserving mapping | Complete | `docs/recon/` artifacts, 79/79 accounted for |
| Import preview | Implemented and tested | Atomicity and E2E import tests |
| Human approval | Implemented and tested | ADMIN-only approval; role rejection tests |
| Authenticated application write | Implemented and tested | Archive rows only; operational counts unchanged |
| Database persistence | Verified in disposable test DB | 79 archive rows; real package check |
| Aquaculture service query | Verified | Archive list service and E2E test N |
| UI display | Verified | `/operations/aquaculture` and `/admin/historical-import` E2E assertions |

## Required human decisions before any promotion

1. Confirm the unit and pond for each batch and event.
2. Supply initial fry counts for hatch 1.6 and hatch 1.7.
3. Supply treatment doses, concentrations, routes and durations.
4. Supply feed bag sizes, purchase amounts, sale prices and buyers.
5. Resolve the preserved conflicts in `docs/recon/RECON_IMPORT_EXCEPTIONS.csv`.
6. Name the authorized approver and the promotion policy.

Promotion is deliberately not implemented. It must be a separate, explicit operation
that references an approved archive record and an operator-supplied destination.

## Production safety

No production database was contacted, migrated or written to. Migration validation and
the real-package import check used disposable local databases only. No production
deployment was performed.
