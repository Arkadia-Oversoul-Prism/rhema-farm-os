import { createHash } from "node:crypto";
import { parseCsvRecords, toCsv } from "./csv";

export type SourceFile = { name: string; bytes: Uint8Array };

export const RECON_COLUMNS = [
  "recon_id",
  "dataset",
  "record_type",
  "item_or_substance",
  "batch_ref_as_stated",
  "pond_ref",
  "event_date_start",
  "event_date_end",
  "date_precision",
  "quantity",
  "unit",
  "quantity_status",
  "description",
  "source_class",
  "source_note",
  "confidence",
  "missing_information",
  "reconciliation_status",
  "reconciliation_ref"
] as const;

export const RECON_DATASETS = [
  {
    file: "RECON_01_batches_hatch_cycles.csv",
    dataset: "batches",
    prefix: "BAT",
    expected: 10,
    destination: "AquacultureCycle / AquacultureObservation"
  },
  {
    file: "RECON_02_farm_operational_events.csv",
    dataset: "events",
    prefix: "EVT",
    expected: 9,
    destination: "AquacultureObservation / AquacultureIncident"
  },
  {
    file: "RECON_03_pond_infrastructure_inventory.csv",
    dataset: "infrastructure",
    prefix: "INF",
    expected: 11,
    destination: "Location / Asset"
  },
  {
    file: "RECON_04_water_quality_observations.csv",
    dataset: "water_quality",
    prefix: "WQ",
    expected: 5,
    destination: "AquacultureObservation"
  },
  {
    file: "RECON_05_feeding_records.csv",
    dataset: "feeding",
    prefix: "FEED",
    expected: 10,
    destination: "AquacultureFeedingEvent"
  },
  {
    file: "RECON_06_mortality_health_incidents.csv",
    dataset: "mortality_health",
    prefix: "MORT",
    expected: 11,
    destination: "AquacultureInspection / MortalityRecord / AquacultureIncident"
  },
  {
    file: "RECON_07_treatments_interventions.csv",
    dataset: "treatments",
    prefix: "TRT",
    expected: 14,
    destination: "AquacultureTreatment"
  },
  {
    file: "RECON_08_feed_purchases_expenditure.csv",
    dataset: "expenditure",
    prefix: "EXP",
    expected: 5,
    destination: "FinanceTransaction"
  },
  {
    file: "RECON_09_harvests_and_sales.csv",
    dataset: "sales",
    prefix: "SAL",
    expected: 4,
    destination: "Order"
  }
] as const;

export const RECON_REFERENCE_FILES = [
  "RECON_10_reconciliation_register.csv",
  "RECON_11_relationship_map.csv",
  "RECON_12_data_dictionary.csv",
  "PHASE2_REPORT.md"
] as const;

export const RECON_OPTIONAL_FILES = ["RECON_IMPORT_SAFETY_MAP.csv"] as const;

export const RECON_REPORT_FILE = "PHASE2_REPORT.md";

const NOT_OPERATIONAL_FACT = new Set([
  "BAT-010",
  "EVT-005",
  "EVT-007",
  "EVT-009",
  "WQ-004",
  "FEED-001",
  "FEED-002",
  "FEED-008",
  "MORT-003",
  "TRT-010",
  "TRT-011",
  "TRT-012",
  "EXP-004",
  "EXP-005",
  "SAL-003"
]);

const REFERENCE_ONLY = new Set([
  "EVT-001",
  "EVT-002",
  "EVT-003",
  "EVT-004",
  "EVT-006",
  "INF-006",
  "INF-007",
  "INF-008",
  "INF-009",
  "EXP-001",
  "SAL-004"
]);

const UNSUPPORTED = new Set(["BAT-004", "BAT-009", "MORT-002", "WQ-002", "FEED-009", "FEED-010"]);
const CONFLICT = new Set(["BAT-002", "BAT-003", "MORT-004", "SAL-002"]);
const IMPORTABLE = new Set(["BAT-005", "BAT-006", "BAT-008", "WQ-001"]);

const BASE_MISSING: Record<string, string[]> = {
  batches: ["unitId", "cycleId", "pondRef"],
  events: ["unitId"],
  infrastructure: ["locationId", "identifier"],
  water_quality: ["unitId", "pondRef", "sampleSource"],
  feeding: ["unitId", "cycleId", "cohortId"],
  mortality_health: ["unitId", "cycleId", "cohortId", "pondRef"],
  treatments: ["unitId", "cycleId", "cohortId"],
  expenditure: ["supplier", "divisionId"],
  sales: ["buyer", "cohortId"]
};

const IMPRECISE_DATE = new Set(["unknown", "approx_day", "approx_range", "approx_year", "range", "overnight"]);

const SOURCE_CLASSES = new Set([
  "SUPPLIED_BY_PRAISE",
  "RECOVERED_NOTE",
  "PHOTO_READ",
  "CALCULATION",
  "CLAUDE_RECOMMENDATION_OR_INFERENCE",
  "UNKNOWN"
]);
const QUANTITY_STATUSES = new Set(["stated", "range_estimate", "unknown"]);
const CONFIDENCES = new Set(["High", "Medium", "Low"]);

export const RECON_CLASSIFICATIONS = [
  "IMPORTABLE_AFTER_CONFIRMATION",
  "REQUIRES_MISSING_INFORMATION",
  "UNSUPPORTED_BY_CURRENT_SCHEMA",
  "CONFLICT_REQUIRES_HUMAN_REVIEW",
  "REFERENCE_ONLY",
  "NOT_AN_OPERATIONAL_FACT"
] as const;

export type ReconClassificationName = (typeof RECON_CLASSIFICATIONS)[number];

export type ReconRow = Record<string, string>;

export type ReconClassification = {
  classification: ReconClassificationName;
  potentialDestination: string | null;
  missingFields: string[];
  conflicts: string[];
  humanConfirmationRequired: boolean;
  importKey: string;
  reason: string;
};

const DESTINATIONS = Object.fromEntries(RECON_DATASETS.map((item) => [item.dataset, item.destination]));

const PERSONAL_FINANCE = /\b(loan|loans|debt|borrow|borrowing|credit|repayment|financing|personal finance)\b/i;

function containsPersonalFinance(row: ReconRow): boolean {
  return Object.values(row).some((value) => PERSONAL_FINANCE.test(value));
}

function redactPersonalFinance(row: ReconRow): ReconRow {
  if (!containsPersonalFinance(row)) return row;
  return {
    ...row,
    description: "[redacted: personal financial information]",
    source_note: "[redacted: personal financial information]",
    item_or_substance: "",
    batch_ref_as_stated: "",
    pond_ref: "",
    event_date_start: "",
    event_date_end: "",
    date_precision: "unknown",
    quantity: "",
    unit: "",
    quantity_status: "unknown",
    missing_information: "",
    _redacted: "personal_financial_information"
  };
}

export function classifyReconRecord(row: ReconRow): ReconClassification {
  const reconId = row.recon_id;
  let classification: ReconClassification["classification"] = "REQUIRES_MISSING_INFORMATION";
  let reason = "Operational record lacks unit, pond, cycle, cohort or a core value; archive only until supplied.";

  if (NOT_OPERATIONAL_FACT.has(reconId)) {
    classification = "NOT_AN_OPERATIONAL_FACT";
    reason = "Recommendation, inference, plan, query or non-operational note; archive only.";
  } else if (REFERENCE_ONLY.has(reconId)) {
    classification = "REFERENCE_ONLY";
    reason = "Reference evidence or context; not an operational event.";
  } else if (UNSUPPORTED.has(reconId)) {
    classification = "UNSUPPORTED_BY_CURRENT_SCHEMA";
    reason = "Range estimate or missing unit cannot be represented by the operational schema without inventing a value.";
  } else if (CONFLICT.has(reconId)) {
    classification = "CONFLICT_REQUIRES_HUMAN_REVIEW";
    reason = "Competing values or attribution conflict requires human review before promotion.";
  } else if (IMPORTABLE.has(reconId)) {
    classification = "IMPORTABLE_AFTER_CONFIRMATION";
    reason = "Precise event or value; only operational linkage needs human confirmation before promotion.";
  }

  const missing = new Set(BASE_MISSING[row.dataset] ?? []);
  const hasQuantity = Boolean(row.quantity && row.quantity.trim() && row.quantity_status !== "unknown");
  const hasUnit = Boolean(row.unit && row.unit.trim() && !/not recorded/i.test(row.unit));
  const preciseDate = Boolean(row.event_date_start && row.event_date_start.trim()) && !IMPRECISE_DATE.has(row.date_precision);

  if (!preciseDate) missing.add("occurredAt");
  if (!preciseDate || IMPRECISE_DATE.has(row.date_precision)) missing.add("exactOccurredAt");
  if (!hasUnit) missing.add("unit");
  if (!hasQuantity) {
    if (row.dataset === "mortality_health") missing.add("count");
    else if (row.dataset === "expenditure") missing.add("amount");
    else if (row.dataset === "batches") missing.add("initialQuantity");
    else if (row.dataset === "infrastructure") missing.add("capacity");
    else missing.add("quantity");
  }
  if (row.dataset === "batches" && ["hatching", "stripping"].includes(row.record_type)) {
    missing.add("initialQuantity");
  }
  if (row.dataset === "treatments") {
    if (!hasQuantity) missing.add("doseAmount");
    if (!hasUnit) missing.add("doseUnit");
  }
  if (row.dataset === "sales") missing.add("unitPrice");

  const conflicts: string[] = [];
  const status = row.reconciliation_status;
  if (["CONFLICT_PRESERVED", "POSSIBLE_OVERLAP", "AMBIGUOUS", "GROUPED_BY_PRAISE"].includes(status)) {
    conflicts.push(`${row.reconciliation_ref || "register"} (${status})`);
  }
  if (classification === "CONFLICT_REQUIRES_HUMAN_REVIEW" && conflicts.length === 0) {
    conflicts.push(`${row.reconciliation_ref || "register"} (human review required)`);
  }

  return {
    classification,
    potentialDestination:
      classification === "NOT_AN_OPERATIONAL_FACT" || classification === "REFERENCE_ONLY"
        ? null
        : DESTINATIONS[row.dataset] ?? null,
    missingFields: [...missing],
    conflicts,
    humanConfirmationRequired:
      classification !== "NOT_AN_OPERATIONAL_FACT" && classification !== "REFERENCE_ONLY",
    importKey: `recon:${reconId}`,
    reason
  };
}

export type ReconItem = ReconClassification & {
  reconId: string;
  redacted: boolean;
  sourceFile: string;
  sourceRow: number;
  sourceLine: number;
  sourceRowHash: string;
  dataset: string;
  recordType: string;
  sourceClass: string;
  confidence: string;
  reconciliationStatus: string;
  reconciliationRef: string | null;
  sourceData: ReconRow;
};

export type ReconAnalysis = {
  sourceChecksum: string;
  sourceFiles: Array<{ name: string; bytes: number; sha256: string }>;
  referenceCounts: Record<string, number>;
  items: ReconItem[];
  counts: {
    total: number;
    byDataset: Record<string, number>;
    byClassification: Record<string, number>;
    byConfidence: Record<string, number>;
    bySourceClass: Record<string, number>;
    files: number;
    datasets: number;
    referenceFiles: number;
    optionalFiles: number;
    redacted: number;
  };
};

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function packageChecksum(files: SourceFile[]): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort((a, b) => a.name.localeCompare(b.name))) {
    hash.update(file.name);
    hash.update("\0");
    hash.update(file.bytes);
    hash.update("\0");
  }
  return hash.digest("hex");
}

function normaliseName(name: string): string {
  return name.split(/[\\/]/).pop() ?? name;
}

function requireText(row: ReconRow, key: string, context: string): void {
  if (!row[key] || !row[key].trim()) throw new Error(`${context}: ${key} is required.`);
}

export function analyseReconstructionPackage(files: SourceFile[]): ReconAnalysis {
  const byName = new Map<string, SourceFile>();
  for (const file of files) {
    const name = normaliseName(file.name);
    if (byName.has(name)) throw new Error(`Duplicate source file: ${name}`);
    byName.set(name, { name, bytes: file.bytes });
  }

  const knownFiles = new Set<string>([
    ...RECON_DATASETS.map((item) => item.file),
    ...RECON_REFERENCE_FILES,
    ...RECON_OPTIONAL_FILES
  ]);
  const unknown = [...byName.keys()].filter((name) => !knownFiles.has(name));
  if (unknown.length) throw new Error(`Unexpected reconstruction files: ${unknown.join(", ")}`);
  const missing = RECON_DATASETS.filter((item) => !byName.has(item.file)).map((item) => item.file);
  const missingReference = RECON_REFERENCE_FILES.filter((name) => !byName.has(name));
  if (missing.length || missingReference.length) {
    throw new Error(`Missing required reconstruction files: ${[...missing, ...missingReference].join(", ")}`);
  }
  const report = byName.get(RECON_REPORT_FILE)!;
  if (report.bytes.length === 0) throw new Error(`${RECON_REPORT_FILE}: the report is empty.`);

  const referenceCounts: Record<string, number> = {};
  for (const name of RECON_REFERENCE_FILES) {
    if (name === RECON_REPORT_FILE) continue;
    const file = byName.get(name)!;
    const { header, records } = parseCsvRecords(new TextDecoder("utf-8", { fatal: false }).decode(file.bytes));
    if (header.length === 0 || records.length === 0) throw new Error(`${name}: the reference table is empty.`);
    referenceCounts[name] = records.length;
  }
  for (const name of RECON_OPTIONAL_FILES) {
    const file = byName.get(name);
    if (file && file.bytes.length === 0) throw new Error(`${name}: the optional file is empty.`);
  }

  const items: ReconItem[] = [];
  const seen = new Set<string>();
  const byDataset: Record<string, number> = {};

  for (const config of RECON_DATASETS) {
    const file = byName.get(config.file)!;
    const text = new TextDecoder("utf-8", { fatal: false }).decode(file.bytes);
    const { header, records } = parseCsvRecords(text);
    if (header.length !== RECON_COLUMNS.length || !RECON_COLUMNS.every((column) => header.includes(column))) {
      throw new Error(`${config.file}: expected the 19-column reconstruction layout.`);
    }
    if (records.length !== config.expected) {
      throw new Error(`${config.file}: expected ${config.expected} records, found ${records.length}.`);
    }
    byDataset[config.dataset] = records.length;

    for (const [rowIndex, row] of records.entries()) {
      const sourceRow = rowIndex + 1;
      const sourceLine = rowIndex + 2;
      const sourceRowHash = createHash("sha256")
        .update(RECON_COLUMNS.map((column) => row[column] ?? "").join("\u0000"))
        .digest("hex");
      const context = `${config.file} row ${sourceRow} (${row.recon_id || "?"})`;
      for (const key of [
        "recon_id",
        "dataset",
        "record_type",
        "date_precision",
        "quantity_status",
        "description",
        "source_class",
        "source_note",
        "confidence",
        "reconciliation_status"
      ]) {
        requireText(row, key, context);
      }
      if (!row.recon_id.startsWith(`${config.prefix}-`)) {
        throw new Error(`${context}: recon_id must start with ${config.prefix}-.`);
      }
      if (row.dataset !== config.dataset) {
        throw new Error(`${context}: dataset must be ${config.dataset}.`);
      }
      if (seen.has(row.recon_id)) throw new Error(`${context}: duplicate recon_id.`);
      seen.add(row.recon_id);
      if (!SOURCE_CLASSES.has(row.source_class)) throw new Error(`${context}: unknown source_class.`);
      if (!QUANTITY_STATUSES.has(row.quantity_status)) throw new Error(`${context}: unknown quantity_status.`);
      if (!CONFIDENCES.has(row.confidence)) throw new Error(`${context}: unknown confidence.`);

      const classification = classifyReconRecord(row);
      const redacted = containsPersonalFinance(row);
      items.push({
        ...classification,
        reconId: row.recon_id,
        redacted,
        sourceFile: config.file,
        sourceRow,
        sourceLine,
        sourceRowHash,
        dataset: row.dataset,
        recordType: row.record_type,
        sourceClass: row.source_class,
        confidence: row.confidence,
        reconciliationStatus: row.reconciliation_status,
        reconciliationRef: row.reconciliation_ref || null,
        sourceData: redactPersonalFinance(row)
      });
    }
  }

  const byClassification: Record<string, number> = {};
  const byConfidence: Record<string, number> = {};
  const bySourceClass: Record<string, number> = {};
  for (const item of items) {
    byClassification[item.classification] = (byClassification[item.classification] ?? 0) + 1;
    byConfidence[item.confidence] = (byConfidence[item.confidence] ?? 0) + 1;
    bySourceClass[item.sourceClass] = (bySourceClass[item.sourceClass] ?? 0) + 1;
  }

  const used = [...byName.values()].filter(
    (file) =>
      RECON_DATASETS.some((item) => item.file === file.name) ||
      RECON_REFERENCE_FILES.includes(file.name as (typeof RECON_REFERENCE_FILES)[number]) ||
      RECON_OPTIONAL_FILES.includes(file.name as (typeof RECON_OPTIONAL_FILES)[number])
  );

  return {
    sourceChecksum: packageChecksum(used),
    sourceFiles: used
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((file) => ({ name: file.name, bytes: file.bytes.length, sha256: digest(file.bytes) })),
    referenceCounts,
    items,
    counts: {
      total: items.length,
      byDataset,
      byClassification,
      byConfidence,
      bySourceClass,
      files: used.length,
      datasets: RECON_DATASETS.length,
      referenceFiles: RECON_REFERENCE_FILES.length,
      optionalFiles: RECON_OPTIONAL_FILES.filter((name) => byName.has(name)).length,
      redacted: items.filter((item) => item.redacted).length
    }
  };
}

export type PromotionStatus =
  | "ELIGIBLE_AFTER_HUMAN_CONFIRMATION"
  | "NOT_ELIGIBLE"
  | "REFERENCE_ONLY"
  | "NON_OPERATIONAL";

export function promotionStatus(item: Pick<ReconItem, "classification">): PromotionStatus {
  if (item.classification === "IMPORTABLE_AFTER_CONFIRMATION") return "ELIGIBLE_AFTER_HUMAN_CONFIRMATION";
  if (item.classification === "REFERENCE_ONLY") return "REFERENCE_ONLY";
  if (item.classification === "NOT_AN_OPERATIONAL_FACT") return "NON_OPERATIONAL";
  return "NOT_ELIGIBLE";
}

export function registerRows(analysis: ReconAnalysis): Array<Record<string, string>> {
  return analysis.items.map((item) => {
    const source = item.sourceData;
    const row: Record<string, string> = {
      archive_record_id: item.reconId,
      package_checksum: analysis.sourceChecksum,
      source_file: item.sourceFile,
      source_row: String(item.sourceRow),
      source_line: String(item.sourceLine),
      source_row_hash: item.sourceRowHash,
      dataset: item.dataset,
      record_type: item.recordType,
      classification: item.classification,
      potential_destination: item.potentialDestination ?? "",
      evidence_type: item.sourceClass,
      confidence: item.confidence,
      reconciliation_status: item.reconciliationStatus,
      reconciliation_ref: item.reconciliationRef ?? "",
      missing_fields: item.missingFields.join("; "),
      conflicts: item.conflicts.join("; "),
      related_hatch: source.batch_ref_as_stated ?? "",
      related_pond: source.pond_ref ?? "",
      related_entities: [
        source.batch_ref_as_stated ? `hatch:${source.batch_ref_as_stated}` : "",
        source.pond_ref ? `pond:${source.pond_ref}` : ""
      ]
        .filter(Boolean)
        .join("; "),
      promotion_status: promotionStatus(item),
      promotion_reason: item.reason,
      human_confirmation_required: String(item.humanConfirmationRequired),
      redacted: String(item.redacted)
    };
    for (const column of RECON_COLUMNS) {
      row[`source_${column}`] = source[column] ?? "";
    }
    return row;
  });
}

export function reconciliationMarkdown(analysis: ReconAnalysis): string {
  const classifications = RECON_CLASSIFICATIONS;
  const datasetRows = RECON_DATASETS.map((config) => {
    const items = analysis.items.filter((item) => item.dataset === config.dataset);
    const cells = classifications.map((classification) => {
      const count = items.filter((item) => item.classification === classification).length;
      return count === 0 ? "0" : String(count);
    });
    return `| ${config.dataset} | ${config.file} | ${items.length} | ${cells.join(" | ")} |`;
  }).join("\n");
  const statusRows = classifications
    .map((classification) => `| ${classification} | ${analysis.counts.byClassification[classification] ?? 0} |`)
    .join("\n");
  const fileRows = analysis.sourceFiles
    .map((file) => `| ${file.name} | ${file.bytes} | \`${file.sha256}\` |`)
    .join("\n");
  return `# Reconstruction reconciliation

## Package identity

- Package checksum (SHA-256): \`${analysis.sourceChecksum}\`
- Regular files in package: **${analysis.counts.files}**
- Operational datasets: **${analysis.counts.datasets}**
- Reference files (including report): **${analysis.counts.referenceFiles}**
- Optional files present: **${analysis.counts.optionalFiles}**
- Source records: **${analysis.counts.total}**
- Personal-finance records redacted: **${analysis.counts.redacted}**

The recovered zip contains 14 entries: one directory entry and 13 regular files
(12 CSVs plus \`PHASE2_REPORT.md\`). No 13th CSV is present. The optional
\`RECON_IMPORT_SAFETY_MAP.csv\` is absent and was not fabricated.

## Records by dataset and classification

| Dataset | Source file | Records | Importable | Missing info | Unsupported | Conflict | Reference | Non-operational |
|---|---|---:|---:|---:|---:|---:|---:|---:|
${datasetRows}
| **Total** | | **${analysis.counts.total}** | ${classifications
    .map((classification) => analysis.counts.byClassification[classification] ?? 0)
    .join(" | ")} |

## Records by classification

| Classification | Count |
|---|---:|
${statusRows}
| **Total** | **${analysis.counts.total}** |

## File inventory

| File | Bytes | SHA-256 |
|---|---:|---|
${fileRows}

## Interpretation rules

- Unknown is not zero.
- Estimated is not verified.
- Suspected disease is not a confirmed diagnosis.
- Missing dates, units and quantities remain missing.
- Conflicting names and dates remain visible.
- No pond assignment, fish count, treatment dose or stock balance was inferred.
- Reconstructed facts, user claims, photographs, calculations, recommendations and unknowns
  remain distinct through \`source_class\` and the row register.
- No record is promoted automatically. Promotion is a future human-controlled workflow.

## Row-level register

See \`RECON_ROW_REGISTER.csv\` for all ${analysis.counts.total} records, including source
file, data row, physical line, source-row hash, original source values, provenance,
confidence, reconciliation status, missing information, conflicts, related hatch/pond
references and promotion eligibility.
`;
}

export function mappingRows(analysis: ReconAnalysis): Array<Record<string, string>> {
  return analysis.items.map((item) => ({
    recon_id: item.reconId,
    dataset: item.dataset,
    record_type: item.recordType,
    classification: item.classification,
    potential_destination: item.potentialDestination ?? "",
    missing_fields: item.missingFields.join("; "),
    conflicts: item.conflicts.join("; "),
    source_class: item.sourceClass,
    redacted: String(item.redacted),
    confidence: item.confidence,
    reconciliation_status: item.reconciliationStatus,
    human_confirmation_required: String(item.humanConfirmationRequired),
    import_key: item.importKey,
    reason: item.reason
  }));
}

export function exceptionRows(analysis: ReconAnalysis): Array<Record<string, string>> {
  return mappingRows(analysis)
    .filter((row) => row.classification !== "IMPORTABLE_AFTER_CONFIRMATION")
    .map((row) => ({
      recon_id: row.recon_id,
      dataset: row.dataset,
      classification: row.classification,
      exception_reason: row.reason,
      missing_fields: row.missing_fields,
      conflicts: row.conflicts,
      required_confirmation: row.human_confirmation_required
    }));
}

export function writeCsv(rows: Array<Record<string, string>>, columns: string[]): string {
  return toCsv(rows, columns);
}
