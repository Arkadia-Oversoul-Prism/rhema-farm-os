import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  analyseReconstructionPackage,
  exceptionRows,
  mappingRows,
  promotionStatus,
  registerRows,
  type SourceFile
} from "../../src/lib/historical-import";

const FIXTURE_DIR = join(process.cwd(), "tests/fixtures/recon-package");

function fixtureFiles(): SourceFile[] {
  return readdirSync(FIXTURE_DIR)
    .filter((name) => /\.(csv|md)$/i.test(name))
    .map((name) => ({ name, bytes: readFileSync(join(FIXTURE_DIR, name)) }));
}

test("the 79-record package is fully accounted for and classified", () => {
  const analysis = analyseReconstructionPackage(fixtureFiles());
  assert.equal(analysis.counts.total, 79);
  assert.equal(new Set(analysis.items.map((item) => item.reconId)).size, 79);
  assert.deepEqual(analysis.counts.byDataset, {
    batches: 10,
    events: 9,
    infrastructure: 11,
    water_quality: 5,
    feeding: 10,
    mortality_health: 11,
    treatments: 14,
    expenditure: 5,
    sales: 4
  });
  assert.deepEqual(analysis.counts.byClassification, {
    IMPORTABLE_AFTER_CONFIRMATION: 4,
    REQUIRES_MISSING_INFORMATION: 39,
    UNSUPPORTED_BY_CURRENT_SCHEMA: 6,
    CONFLICT_REQUIRES_HUMAN_REVIEW: 4,
    REFERENCE_ONLY: 11,
    NOT_AN_OPERATIONAL_FACT: 15
  });
  assert.equal(mappingRows(analysis).length, 79);
  assert.equal(exceptionRows(analysis).length, 75);
  assert.equal(registerRows(analysis).length, 79);
  assert.equal(analysis.counts.files, 13);
  assert.equal(analysis.counts.datasets, 9);
  assert.equal(analysis.counts.referenceFiles, 4);
  assert.equal(analysis.counts.optionalFiles, 0);
  assert.equal(analysis.counts.redacted, 2);
});

test("classification preserves provenance and marks conflicts", () => {
  const analysis = analyseReconstructionPackage(fixtureFiles());
  const byId = new Map(analysis.items.map((item) => [item.reconId, item]));

  assert.equal(byId.get("BAT-004")?.classification, "UNSUPPORTED_BY_CURRENT_SCHEMA");
  assert.equal(byId.get("BAT-002")?.classification, "CONFLICT_REQUIRES_HUMAN_REVIEW");
  assert.ok((byId.get("BAT-002")?.conflicts.length ?? 0) > 0);
  assert.equal(byId.get("BAT-005")?.classification, "IMPORTABLE_AFTER_CONFIRMATION");
  assert.equal(byId.get("TRT-010")?.classification, "NOT_AN_OPERATIONAL_FACT");
  assert.equal(byId.get("SAL-004")?.classification, "REFERENCE_ONLY");
  assert.equal(byId.get("FEED-006")?.sourceData.source_class, "SUPPLIED_BY_PRAISE");
  assert.equal(byId.get("FEED-006")?.sourceData.quantity, "");
  assert.equal(byId.get("FEED-006")?.sourceData.quantity_status, "unknown");
  const batch = byId.get("BAT-001");
  assert.equal(batch?.sourceFile, "RECON_01_batches_hatch_cycles.csv");
  assert.equal(batch?.sourceRow, 1);
  assert.equal(batch?.sourceLine, 2);
  assert.equal(batch?.sourceRowHash.length, 64);
  assert.equal(batch?.sourceData.recon_id, "BAT-001");
  assert.equal(batch ? promotionStatus(batch) : null, "NOT_ELIGIBLE");

  const loanRecord = byId.get("EVT-009");
  assert.equal(loanRecord?.redacted, true);
  assert.equal(loanRecord?.sourceData._redacted, "personal_financial_information");
  assert.ok(!JSON.stringify(loanRecord?.sourceData).toLowerCase().includes("loan"));
});

test("the package checksum is stable regardless of upload order", () => {
  const files = fixtureFiles();
  const first = analyseReconstructionPackage(files);
  const second = analyseReconstructionPackage([...files].reverse());
  assert.equal(first.sourceChecksum, second.sourceChecksum);
});

test("missing files and truncated datasets are rejected", () => {
  const files = fixtureFiles();
  assert.throws(
    () => analyseReconstructionPackage(files.filter((file) => file.name !== "RECON_06_mortality_health_incidents.csv")),
    /Missing required reconstruction files/
  );
  const truncated = files.map((file) =>
    file.name === "RECON_01_batches_hatch_cycles.csv"
      ? { ...file, bytes: Buffer.from(file.bytes).subarray(0, 200) }
      : file
  );
  assert.throws(() => analyseReconstructionPackage(truncated), /RECON_01/);
  assert.throws(
    () => analyseReconstructionPackage(files.filter((file) => file.name !== "PHASE2_REPORT.md")),
    /Missing required reconstruction files/
  );
  assert.throws(
    () => analyseReconstructionPackage([
      ...files,
      { name: "unexpected.csv", bytes: Buffer.from("recon_id,dataset\nX-1,events\n") }
    ]),
    /Unexpected reconstruction files/
  );
});
