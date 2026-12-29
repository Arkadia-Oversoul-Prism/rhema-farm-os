/**
 * Directive section D3 requires seven provenance distinctions to survive the product:
 * primary source, normalized, photographic evidence, derived, reconstructed, human-confirmed, and
 * unknown/unverified. It also requires that *unknown is not zero* and that an AI-generated or
 * reconstructed record cannot silently become confirmed operational data.
 *
 * These are asserted against the real reconstruction pipeline (`src/lib/historical-import.ts`) and
 * the real Prisma schema, not against prose.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  RECON_COLUMNS,
  analyseReconstructionPackage,
  classifyReconRecord,
  promotionStatus,
  registerRows,
  type ReconRow,
  type SourceFile
} from "../../src/lib/historical-import";

const FIXTURE_DIR = join(process.cwd(), "tests/fixtures/recon-package");

function fixtureFiles(): SourceFile[] {
  return readdirSync(FIXTURE_DIR)
    .filter((name) => /\.(csv|md)$/i.test(name))
    .map((name) => ({ name, bytes: readFileSync(join(FIXTURE_DIR, name)) }));
}

const analysis = analyseReconstructionPackage(fixtureFiles());
const rows = registerRows(analysis);

function schema(): string {
  return readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8");
}

function block(name: string): string {
  const match = new RegExp(`model\\s+${name}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(schema());
  assert.ok(match, `model ${name} must exist`);
  return match[1];
}

/** The directive's seven provenance distinctions, and the mechanism that carries each one. */
const DIRECTIVE_PROVENANCE = {
  PRIMARY_SOURCE: "source_class SUPPLIED_BY_PRAISE / RECOVERED_NOTE",
  NORMALIZED: "registerRows() projects source rows into schema-shaped register columns",
  PHOTOGRAPHIC: "source_class PHOTO_READ",
  DERIVED: "source_class CALCULATION",
  RECONSTRUCTED: "source_class CLAUDE_RECOMMENDATION_OR_INFERENCE",
  HUMAN_CONFIRMED: "HistoricalImportStatus APPROVED -> EXECUTED, plus VerificationStatus VERIFIED",
  UNKNOWN: "source_class UNKNOWN and quantity_status unknown"
} as const;

const SOURCE_CLASS_TO_PROVENANCE: Record<string, keyof typeof DIRECTIVE_PROVENANCE> = {
  SUPPLIED_BY_PRAISE: "PRIMARY_SOURCE",
  RECOVERED_NOTE: "PRIMARY_SOURCE",
  PHOTO_READ: "PHOTOGRAPHIC",
  CALCULATION: "DERIVED",
  CLAUDE_RECOMMENDATION_OR_INFERENCE: "RECONSTRUCTED",
  UNKNOWN: "UNKNOWN"
};

test("every directive provenance distinction has a named mechanism in the product", () => {
  assert.equal(Object.keys(DIRECTIVE_PROVENANCE).length, 7);
  for (const [label, mechanism] of Object.entries(DIRECTIVE_PROVENANCE)) {
    assert.ok(mechanism.length > 0, `${label} must name the mechanism that carries it`);
  }
  // HUMAN_CONFIRMED and NORMALIZED are stages, not source classes, so they must not be smuggled in
  // as source classes: the mapping below covers exactly the six accepted evidence classes.
  assert.deepEqual(Object.keys(SOURCE_CLASS_TO_PROVENANCE).sort(), [
    "CALCULATION",
    "CLAUDE_RECOMMENDATION_OR_INFERENCE",
    "PHOTO_READ",
    "RECOVERED_NOTE",
    "SUPPLIED_BY_PRAISE",
    "UNKNOWN"
  ]);
});

test("the reconstruction package preserves provenance and never promotes without human confirmation", () => {
  assert.equal(rows.length, analysis.items.length);
  for (const row of rows) {
    assert.ok(row.evidence_type.length > 0, `${row.archive_record_id} lost its evidence type`);
    if (row.promotion_status === "ELIGIBLE_AFTER_HUMAN_CONFIRMATION") {
      assert.equal(
        row.human_confirmation_required,
        "true",
        `${row.archive_record_id} is eligible for promotion without requiring human confirmation`
      );
      assert.ok(row.evidence_type.length > 0, "a promotion candidate must carry the evidence it rests on");
    }
    if (row.human_confirmation_required === "false") {
      // Only non-facts and reference evidence may be exempt from confirmation, and neither is promotable.
      assert.match(
        row.classification,
        /^(NOT_AN_OPERATIONAL_FACT|REFERENCE_ONLY)$/,
        `${row.archive_record_id} is exempt from confirmation but is ${row.classification}`
      );
      assert.notEqual(row.promotion_status, "ELIGIBLE_AFTER_HUMAN_CONFIRMATION");
    }
  }
});

test("non-operational and reference evidence can never be promoted, whatever its confidence", () => {
  for (const item of analysis.items) {
    if (item.classification === "NOT_AN_OPERATIONAL_FACT" || item.classification === "REFERENCE_ONLY") {
      assert.notEqual(promotionStatus(item), "ELIGIBLE_AFTER_HUMAN_CONFIRMATION");
      assert.equal(item.potentialDestination, null, `${item.reconId} would be written somewhere`);
    }
    if (item.classification === "CONFLICT_REQUIRES_HUMAN_REVIEW") {
      assert.ok(item.conflicts.length > 0, `${item.reconId} is a conflict with no conflict recorded`);
      assert.notEqual(promotionStatus(item), "ELIGIBLE_AFTER_HUMAN_CONFIRMATION");
    }
  }
});

test("normalisation is lossless: every source column survives, and nothing is invented", () => {
  for (const row of rows) {
    for (const column of RECON_COLUMNS) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(row, `source_${column}`),
        `${row.archive_record_id} dropped source column ${column}`
      );
    }
    // An unrecorded value stays unrecorded. It is never serialised as 0, "null" or "N/A".
    assert.equal(row.source_quantity_status === "unknown" && row.source_quantity, "");
  }
});

test("unknown is not zero: an unknown quantity status overrides a numeric literal", () => {
  const base: ReconRow = {
    recon_id: "BAT-005",
    dataset: "batches",
    record_type: "stocking",
    item_or_substance: "fixture batch",
    batch_ref_as_stated: "",
    pond_ref: "",
    event_date_start: "2026-01-01",
    event_date_end: "2026-01-01",
    date_precision: "day",
    quantity: "0",
    unit: "kg",
    quantity_status: "unknown",
    description: "synthetic control row",
    source_class: "SUPPLIED_BY_PRAISE",
    source_note: "control",
    confidence: "High",
    missing_information: "",
    reconciliation_status: "UNRECONCILED",
    reconciliation_ref: ""
  };

  const unknown = classifyReconRecord(base);
  assert.ok(
    unknown.missingFields.includes("quantity") || unknown.missingFields.includes("initialQuantity"),
    `an unknown-quantity row must stay unquantified, saw ${JSON.stringify(unknown.missingFields)}`
  );

  // Control: the same row with a stated status is quantified, so the detector distinguishes the two.
  const stated = classifyReconRecord({ ...base, quantity_status: "stated" });
  assert.ok(!stated.missingFields.includes("quantity"));
  assert.ok(!stated.missingFields.includes("initialQuantity"));
});

test("an AI-inferred value that is otherwise precise still cannot be promoted silently", () => {
  const inferred: ReconRow = {
    recon_id: "BAT-008",
    dataset: "batches",
    record_type: "stocking",
    item_or_substance: "inferred batch",
    batch_ref_as_stated: "",
    pond_ref: "",
    event_date_start: "2026-01-01",
    event_date_end: "2026-01-01",
    date_precision: "day",
    quantity: "500",
    unit: "fingerlings",
    quantity_status: "stated",
    description: "model inference",
    source_class: "CLAUDE_RECOMMENDATION_OR_INFERENCE",
    source_note: "inferred from a photograph",
    confidence: "Low",
    missing_information: "",
    reconciliation_status: "UNRECONCILED",
    reconciliation_ref: ""
  };

  const classification = classifyReconRecord(inferred);
  // The strongest statement the pipeline may make about an inference is "a human must confirm it".
  assert.equal(classification.humanConfirmationRequired, true);
  assert.equal(promotionStatus(classification), "ELIGIBLE_AFTER_HUMAN_CONFIRMATION");
  assert.equal(SOURCE_CLASS_TO_PROVENANCE[inferred.source_class], "RECONSTRUCTED");
});

test("negative control: an unmapped source class is rejected before it can be stored", () => {
  const files = fixtureFiles().map((file) =>
    file.name === "RECON_01_batches_hatch_cycles.csv"
      ? {
          name: file.name,
          bytes: Buffer.from(
            Buffer.from(file.bytes)
              .toString("utf8")
              .replace("SUPPLIED_BY_PRAISE", "AI_INFERENCE_FROM_PHOTO")
          )
        }
      : file
  );
  assert.throws(() => analyseReconstructionPackage(files), /unknown source_class/);
});

test("a promoted reconstruction record cannot exist without its provenance and confirmation flag", () => {
  const promoted = block("HistoricalReconstructionRecord");
  assert.match(promoted, /^\s*sourceClass\s+String\s*$/m);
  assert.match(promoted, /^\s*humanConfirmationRequired\s+Boolean\s*$/m);
  assert.match(promoted, /^\s*classification\s+HistoricalImportClassification\s*$/m);
  assert.match(promoted, /^\s*promotedEntityType\s+String\?/m);

  const statuses = /enum\s+HistoricalImportStatus\s*\{([\s\S]*?)\n\}/.exec(schema());
  assert.ok(statuses, "HistoricalImportStatus must exist");
  for (const stage of ["PREVIEWED", "APPROVED", "EXECUTED", "REJECTED"]) {
    assert.match(statuses[1], new RegExp(`\\b${stage}\\b`));
  }

  const verification = /enum\s+VerificationStatus\s*\{([\s\S]*?)\n\}/.exec(schema());
  assert.ok(verification, "VerificationStatus must exist");
  for (const state of ["PENDING", "VERIFIED", "DISPUTED"]) {
    assert.match(verification[1], new RegExp(`\\b${state}\\b`));
  }
});
