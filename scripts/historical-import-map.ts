import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  analyseReconstructionPackage,
  exceptionRows,
  mappingRows,
  RECON_COLUMNS,
  reconciliationMarkdown,
  registerRows,
  writeCsv
} from "../src/lib/historical-import";

const directory = process.argv[2];
if (!directory) {
  console.error("Usage: npm run recon:map -- <directory containing RECON_*.csv and PHASE2_REPORT.md>");
  process.exit(1);
}

const files = readdirSync(directory)
  .filter((name) => /\.(csv|md)$/i.test(name))
  .map((name) => ({ name, bytes: readFileSync(join(directory, name)) }));

const analysis = analyseReconstructionPackage(files);
const mapping = mappingRows(analysis);
const exceptions = exceptionRows(analysis);
const register = registerRows(analysis);
const output = "docs/recon";
mkdirSync(output, { recursive: true });

writeFileSync(
  join(output, "RECON_IMPORT_MAPPING.csv"),
  writeCsv(mapping, [
    "recon_id",
    "dataset",
    "record_type",
    "classification",
    "potential_destination",
    "missing_fields",
    "conflicts",
    "source_class",
    "redacted",
    "confidence",
    "reconciliation_status",
    "human_confirmation_required",
    "import_key",
    "reason"
  ])
);
writeFileSync(
  join(output, "RECON_ROW_REGISTER.csv"),
  writeCsv(register, [
    "archive_record_id",
    "package_checksum",
    "source_file",
    "source_row",
    "source_line",
    "source_row_hash",
    "dataset",
    "record_type",
    "classification",
    "potential_destination",
    "evidence_type",
    "confidence",
    "reconciliation_status",
    "reconciliation_ref",
    "missing_fields",
    "conflicts",
    "related_hatch",
    "related_pond",
    "related_entities",
    "promotion_status",
    "promotion_reason",
    "human_confirmation_required",
    "redacted",
    ...RECON_COLUMNS.map((column) => `source_${column}`)
  ])
);
writeFileSync(
  join(output, "RECON_RECONCILIATION.md"),
  reconciliationMarkdown(analysis)
);
writeFileSync(
  join(output, "RECON_IMPORT_EXCEPTIONS.csv"),
  writeCsv(exceptions, [
    "recon_id",
    "dataset",
    "classification",
    "exception_reason",
    "missing_fields",
    "conflicts",
    "required_confirmation"
  ])
);

const classificationRows = Object.entries(analysis.counts.byClassification)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([name, count]) => `| \`${name}\` | ${count} |`)
  .join("\n");
const datasetRows = Object.entries(analysis.counts.byDataset)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([name, count]) => `| ${name} | ${count} |`)
  .join("\n");
const fileRows = analysis.sourceFiles
  .map((file) => `| \`${file.name}\` | ${file.bytes} | \`${file.sha256}\` |`)
  .join("\n");

writeFileSync(
  join(output, "RECON_IMPORT_SUMMARY.md"),
  `# Historical reconstruction import mapping

Generated from the Phase 2 reconstruction package. The row-level register contains the
original source values for every non-redacted record; the two personal-finance records
are redacted before the register is written.

- Package checksum (SHA-256): \`${analysis.sourceChecksum}\`
- Zip entries: **14** (one directory entry plus 13 regular files)
- Regular files: **${analysis.counts.files}** (12 CSVs plus \`PHASE2_REPORT.md\`)
- Datasets: **${analysis.counts.datasets}**
- Reference files: **${analysis.counts.referenceFiles}**
- Records: **${analysis.counts.total}**
- Unique reconstruction IDs: **${analysis.counts.total}**
- Operational records eligible for immediate import: **0**
- Records eligible for the historical reconstruction archive: **${analysis.counts.total}**
- Records with personal financial details redacted: **${analysis.counts.redacted}**

## Classification counts

| Classification | Count |
|---|---:|
${classificationRows}

## Dataset counts

| Dataset | Count |
|---|---:|
${datasetRows}

## Source files

| File | Bytes | SHA-256 |
|---|---:|---|
${fileRows}

## Import decision

All ${analysis.counts.total} records are reconstructions, not originals. No record has a
confirmed aquaculture unit, pond, cycle or cohort, and several records have range
quantities, unknown units, missing doses or conflicting values. The package is therefore
**not imported into operational tables**. It is archived in
\`HistoricalReconstructionRecord\` with provenance, confidence, reconciliation status,
missing fields and conflicts preserved. Personal loan and financing details are redacted
before storage; they are not returned by the archive API or the operator UI.

\`IMPORTABLE_AFTER_CONFIRMATION\` means the record has a precise date and a concrete event
or value, and only its operational linkage needs a human decision before promotion. It
does not mean the record is current stock or a verified operational fact.

## Required human decisions before any promotion

1. Confirm the unit and pond for each batch and event.
2. Supply initial fry counts for hatch 1.6 and hatch 1.7.
3. Supply treatment doses, concentrations, routes and durations.
4. Supply feed bag sizes, purchase amounts, sale prices and buyers.
5. Resolve the preserved conflicts in \`RECON_IMPORT_EXCEPTIONS.csv\`.
6. Name the authorized approver and the promotion policy.

## Import path

The governed path is: preview (authorized operations user) → approve (ADMIN) → execute
(ADMIN). Preview creates a batch and staging items only. Execution creates archive rows
only; it never writes to \`FishCohort\`, \`MortalityRecord\`, \`AquacultureObservation\`,
\`AquacultureFeedingEvent\`, \`AquacultureTreatment\` or \`AquacultureIncident\`.
`
);

console.log(JSON.stringify(analysis.counts, null, 2));
console.log(`Wrote ${output}/RECON_IMPORT_MAPPING.csv (${mapping.length} rows)`);
console.log(`Wrote ${output}/RECON_ROW_REGISTER.csv (${register.length} rows)`);
console.log(`Wrote ${output}/RECON_RECONCILIATION.md`);
console.log(`Wrote ${output}/RECON_IMPORT_EXCEPTIONS.csv (${exceptions.length} rows)`);
