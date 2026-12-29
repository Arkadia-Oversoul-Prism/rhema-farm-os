# Archive import safety audit

Scope: current main implementation (`d712da0983fbcf88e57458b9152c377129ddd235`).
No archive package was imported during this audit.

## 1. Package identity and validation

`src/lib/historical-import.ts` defines the package contract:

- 12 dataset CSVs (`RECON_01`–`RECON_09`, `RECON_10`–`RECON_12` split between data and
  reference files).
- Required reference files: `RECON_10_reconciliation_register.csv`,
  `RECON_11_relationship_map.csv`, `RECON_12_data_dictionary.csv`, and
  `PHASE2_REPORT.md`.
- Optional `RECON_IMPORT_SAFETY_MAP.csv`; it is absent in the recovered package and was
  not fabricated.
- The report file must be present and non-empty.
- Every reference table must be non-empty.
- Unknown files are rejected.
- Duplicate filenames are rejected.
- Each dataset must have the exact expected record count.
- Every data file must have the 19-column reconstruction layout.
- The recovered package has 79 records; the validation expects all 79.

`packageChecksum()` hashes the sorted file names and full file bytes with SHA-256. The
checksum is used as the unique package identity. The recovered package checksum is
`fa958ecb4e55fb97997866b25fdfaf702d0d1df181b8a1707556d4586e758653`.

## 2. Source-row provenance

For each CSV row, the importer stores:

- source filename
- 1-based data row
- 1-based physical line
- SHA-256 of the canonical 19 source-column values
- original source values, except for redacted records
- dataset, record type, source class, confidence, reconciliation status, missing fields,
  and conflicts

The row hash is calculated server-side from the source row, not accepted from the client.
It is preserved on both `HistoricalImportItem` and `HistoricalReconstructionRecord`.

## 3. Personal-finance redaction

`containsPersonalFinance()` uses a case-insensitive term set covering loan, debt, borrow,
credit, repayment, financing, and personal finance.

`redactPersonalFinance()` replaces:

- description
- source note
- item/substance
- batch reference
- pond reference
- start/end dates
- date precision
- quantity and unit
- quantity status
- missing information

with blank values or
`[redacted: personal financial information]`, and adds
`_redacted: personal_financial_information`.

This happens before the staging item is written and before archive execution. The
archive UI shows a redaction notice and the normal archive fields, not the source loan
text. The row register is also written from the redacted source data.

### Residual privacy note

The `sourceRowHash` is calculated from the original row **before** redaction, for all
rows including the two redacted records. It is a one-way SHA-256 digest, not plaintext,
and the package checksum also necessarily hashes the original package bytes. However, a
low-entropy personal-finance row could in principle be guessed and checked against the
hash. If the privacy requirement is interpreted as “no derivation from loan data may be
stored,” the redacted row hashes and the package checksum need a separate privacy review.
No loan text is present in the committed register or archive API response.

## 4. Duplicate and overlapping package handling

- `HistoricalImportBatch.sourceChecksum` is unique.
- Re-previewing the same checksum returns the existing batch with `reused: true`.
- A database race on the unique checksum is caught by `P2002` and re-read.
- `HistoricalReconstructionRecord.importKey` is unique (`recon:<reconId>`).
- Execution pre-checks all import keys and returns `409` if any archive record already
  exists, rather than silently skipping.
- `createMany` no longer uses `skipDuplicates`; overlapping records fail the transaction.
- Preview, approval, and execution each use `withSerializable` with retry on serialization
  conflicts.

## 5. Idempotency

- The package checksum prevents duplicate preview batches.
- Re-executing an `EXECUTED` batch returns `alreadyExecuted: true`, `accepted: 0`, and
  does not create rows.
- Re-approving an approved/executed batch is idempotent and does not add an audit event.
- The archive record `importKey` unique constraint is the final duplicate guard.

## 6. Audit and authorization

- Preview requires `ops:write`.
- Approval and execution require `user:manage` (ADMIN).
- Archive read services require `ops:read`.
- Archive UI/API calls the service; authorization is not delegated to the client.
- `historical_import.preview`, `historical_import.approve`, and
  `historical_import.execute` audit events are written in the same Prisma transaction as
  the corresponding batch mutation.
- Audit context contains package name, checksum, counts, and accepted/skipped values; it
  does not contain credentials or loan text.
- The archive is read-only. There is no promotion endpoint, no “approve record” button,
  and no write path into `FishCohort`, `MortalityRecord`, `AquacultureObservation`,
  `AquacultureIncident`, or other operational tables.
- `promotedEntityType` and `promotedEntityId` exist only as future fields; they are not
  written by any current route.

## 7. Existing tests

- Unit tests cover classification, row locators, package counts, redaction, and
  promotion boundaries.
- Atomicity tests cover preview/approve/execute, duplicate package rejection, audit
  transactionality, and redacted record persistence.
- E2E test N covers import, role rejection, archive read API, archive UI, record detail,
  empty archive controls for non-admin, and the redacted record detail. The test suite
  passes 15/15.
- No test imports the 79 records into production; all tests use disposable local databases.

## 8. Verification result

**Archive import safety: PASS with one residual privacy review item.**

The safeguards prevent duplicate imports, preserve provenance, require ADMIN approval and
execution, write audit events transactionally, and keep the archive read-only. The only
open privacy question is whether storing a SHA-256 of the original redacted row is
acceptable under the strictest interpretation of “without exposing loan information.”
