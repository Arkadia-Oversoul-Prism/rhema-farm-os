import { z } from "zod";

export const HARVEST_PROVENANCES = ["PRIMARY", "RECONSTRUCTED", "IMPORTED", "DERIVED"] as const;
export const HARVEST_QUANTITY_STATUSES = ["MEASURED", "ESTIMATED", "UNKNOWN"] as const;
export const HARVEST_DECISIONS = ["VERIFIED", "DISPUTED"] as const;

export type HarvestProvenance = (typeof HARVEST_PROVENANCES)[number];
export type HarvestQuantityStatus = (typeof HARVEST_QUANTITY_STATUSES)[number];

const optionalText = (max: number) => z.string().trim().max(max).optional();

/**
 * `strict()` is deliberate: `verification`, `decidedById` and `divisionId` are
 * server-owned, so a client that supplies them is rejected rather than quietly
 * ignored. A caller must not be able to record a harvest as already confirmed.
 */
export const harvestInput = z
  .object({
    divisionId: z.string().min(1),
    product: z.string().trim().min(1).max(80),
    harvestedAt: z.string(),
    quantity: z.coerce.number().positive().max(100000000).optional(),
    quantityUnit: optionalText(20),
    quantityStatus: z.enum(HARVEST_QUANTITY_STATUSES).optional(),
    provenance: z.enum(HARVEST_PROVENANCES),
    locationId: z.string().min(1).optional(),
    cycleId: z.string().min(1).optional(),
    sourceRef: optionalText(200),
    notes: optionalText(500)
  })
  .strict();

export const harvestDecisionInput = z
  .object({
    decision: z.enum(HARVEST_DECISIONS),
    evidenceRef: z.string().trim().min(3).max(200)
  })
  .strict();

export class HarvestRuleError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "HarvestRuleError";
    this.code = code;
  }
}

export type HarvestQuantity = {
  quantity?: number | null;
  quantityUnit?: string | null;
  quantityStatus?: HarvestQuantityStatus | null;
};

/**
 * A quantity is only a measurement when it carries both a value and a unit, and
 * an unmeasured harvest must carry neither. Coercing a missing measurement to 0
 * would enter a production total nobody observed; carrying a unit with no value
 * would describe a measurement that does not exist.
 *
 * Returns the normalised pair so the caller stores exactly what was validated.
 */
export function resolveQuantity(input: HarvestQuantity): {
  quantity: number | null;
  quantityUnit: string | null;
  quantityStatus: HarvestQuantityStatus;
} {
  const rawUnit = typeof input.quantityUnit === "string" ? input.quantityUnit.trim() : "";
  const unit = rawUnit.length > 0 ? rawUnit : null;
  const hasValue = input.quantity !== undefined && input.quantity !== null;
  const status: HarvestQuantityStatus = input.quantityStatus ?? (hasValue ? "MEASURED" : "UNKNOWN");

  if (status === "UNKNOWN") {
    if (hasValue) {
      throw new HarvestRuleError(
        "QUANTITY_CONTRADICTS_STATUS",
        "A harvest recorded as UNKNOWN cannot carry a quantity. Record it as MEASURED or ESTIMATED instead."
      );
    }
    if (unit) {
      throw new HarvestRuleError(
        "UNIT_WITHOUT_QUANTITY",
        "A quantity unit without a quantity is not a measurement."
      );
    }
    return { quantity: null, quantityUnit: null, quantityStatus: "UNKNOWN" };
  }

  if (!hasValue) {
    throw new HarvestRuleError(
      "QUANTITY_REQUIRED",
      `A harvest recorded as ${status} must carry a quantity, or be recorded as UNKNOWN.`
    );
  }
  if (!unit) {
    throw new HarvestRuleError(
      "UNIT_REQUIRED",
      "State the unit for a recorded quantity, or leave the quantity unrecorded."
    );
  }
  return { quantity: input.quantity as number, quantityUnit: unit, quantityStatus: status };
}

/**
 * A claim about the past has to name where it came from. A PRIMARY record is
 * the observation itself; the other three are reconstructions of an observation
 * somebody else made, so an un-referenced one cannot be checked and cannot be
 * confirmed later without inventing its origin.
 */
export function assertProvenanceIsTraceable(provenance: HarvestProvenance, sourceRef: string | null | undefined): void {
  if (provenance === "PRIMARY") return;
  if (!sourceRef || sourceRef.trim().length === 0) {
    throw new HarvestRuleError(
      "SOURCE_REF_REQUIRED",
      `A ${provenance} harvest must name the record it was reconstructed from.`
    );
  }
}

export function describeProvenance(provenance: HarvestProvenance): string {
  switch (provenance) {
    case "PRIMARY":
      return "Recorded by an operator at the time of the harvest";
    case "RECONSTRUCTED":
      return "Rebuilt after the fact from an existing record";
    case "IMPORTED":
      return "Brought in from an external file or system";
    case "DERIVED":
      return "Computed from other records";
  }
}
