import type { HarvestProvenance } from "./harvest-validation";

export type HarvestVerification = "PENDING" | "VERIFIED" | "DISPUTED";

export type HarvestRow = {
  provenance: HarvestProvenance;
  verification: HarvestVerification;
  quantity: number | null;
  quantityUnit: string | null;
};

export type HarvestSummary = {
  records: number;
  /** Rows carrying a usable measurement, and rows that carry none. */
  measuredRecords: number;
  quantityUnknownCount: number;
  /**
   * Everything recorded, whatever its provenance. This is a ledger figure, not a
   * production figure: a reconstruction is not an observation.
   */
  recordedByUnit: Record<string, number>;
  /** PRIMARY records, measured, whether or not a human has confirmed them. */
  primaryByUnit: Record<string, number>;
  /** The only figure that may be reported as production: primary and human-confirmed. */
  confirmedByUnit: Record<string, number>;
  /** Primary records still awaiting a human decision. */
  awaitingDecisionCount: number;
  provenanceCounts: Record<HarvestProvenance, number>;
};

const EMPTY_PROVENANCE: Record<HarvestProvenance, number> = {
  PRIMARY: 0,
  RECONSTRUCTED: 0,
  IMPORTED: 0,
  DERIVED: 0
};

function add(target: Record<string, number>, unit: string, amount: number): void {
  target[unit] = (target[unit] ?? 0) + amount;
}

/**
 * Totals are kept separate by unit and by provenance because adding across
 * either would produce a number that is wrong and looks right: 30 kg of catfish
 * plus 12 rabbits is not 42 of anything, and a reconstructed harvest added to a
 * measured one reports a season that was never observed.
 *
 * A row with no quantity is counted as unknown, never as 0 — otherwise the
 * total is unchanged but the record count claims a measurement that never
 * happened.
 */
export function summariseHarvests(rows: HarvestRow[]): HarvestSummary {
  const summary: HarvestSummary = {
    records: rows.length,
    measuredRecords: 0,
    quantityUnknownCount: 0,
    recordedByUnit: {},
    primaryByUnit: {},
    confirmedByUnit: {},
    awaitingDecisionCount: 0,
    provenanceCounts: { ...EMPTY_PROVENANCE }
  };

  for (const row of rows) {
    summary.provenanceCounts[row.provenance] += 1;

    const unit = row.quantityUnit?.trim() ?? "";
    if (row.quantity === null || unit.length === 0) {
      summary.quantityUnknownCount += 1;
      continue;
    }

    summary.measuredRecords += 1;
    add(summary.recordedByUnit, unit, row.quantity);

    if (row.provenance !== "PRIMARY") continue;

    add(summary.primaryByUnit, unit, row.quantity);
    if (row.verification === "VERIFIED") {
      add(summary.confirmedByUnit, unit, row.quantity);
    } else if (row.verification === "PENDING") {
      summary.awaitingDecisionCount += 1;
    }
  }

  return summary;
}

export function describeQuantity(quantity: number | null, unit: string | null): string {
  if (quantity === null || !unit) return "not measured";
  return `${quantity} ${unit}`;
}
