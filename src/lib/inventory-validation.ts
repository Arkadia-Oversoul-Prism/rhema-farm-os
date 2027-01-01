import { z } from "zod";

export const INVENTORY_MOVEMENT_KINDS = ["RECEIPT", "SURPLUS", "ISSUE", "ADJUSTMENT"] as const;
export const INVENTORY_PROVENANCES = ["PRIMARY", "RECONSTRUCTED", "IMPORTED", "DERIVED"] as const;
export const INVENTORY_DECISIONS = ["VERIFIED", "DISPUTED"] as const;

export type InventoryMovementKind = (typeof INVENTORY_MOVEMENT_KINDS)[number];
export type InventoryProvenance = (typeof INVENTORY_PROVENANCES)[number];

/** Kinds that add stock. Everything else subtracts, and nothing may do both. */
export const INCREASING_KINDS: readonly InventoryMovementKind[] = ["RECEIPT", "SURPLUS"];
export const DECREASING_KINDS: readonly InventoryMovementKind[] = ["ISSUE", "ADJUSTMENT"];

const optionalText = (max: number) => z.string().trim().max(max).optional();

/**
 * `strict()` is deliberate. `unit` on a movement, `verification`, `decidedById`
 * and the item's own balance are server-owned, so a caller that supplies them is
 * rejected rather than quietly ignored: a client must not be able to record stock
 * as already confirmed, and must not be able to re-denominate an item by posting
 * a movement in a different unit.
 */
export const inventoryItemInput = z
  .object({
    divisionId: z.string().min(1),
    name: z.string().trim().min(1).max(120),
    unit: z.string().trim().min(1).max(20),
    sku: optionalText(40),
    category: optionalText(60),
    reorderLevel: z.coerce.number().positive().max(100000000).optional(),
    notes: optionalText(500)
  })
  .strict();

export const inventoryMovementInput = z
  .object({
    kind: z.enum(INVENTORY_MOVEMENT_KINDS),
    quantity: z.coerce.number().positive().max(100000000),
    occurredAt: z.string(),
    provenance: z.enum(INVENTORY_PROVENANCES),
    sourceRef: optionalText(200),
    notes: optionalText(500)
  })
  .strict();

export const inventoryDecisionInput = z
  .object({
    decision: z.enum(INVENTORY_DECISIONS),
    evidenceRef: z.string().trim().min(3).max(200)
  })
  .strict();

export class InventoryRuleError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "InventoryRuleError";
    this.code = code;
  }
}

/** DECIMAL(14,3) stores thousandths. A finer value would be rounded on the way in. */
const STOCK_SCALE = 3;

/**
 * A quantity is stored exactly or refused. Rounding `0.0004` to `0.000` would
 * record a movement of zero as though it were a movement of something, and
 * rounding it up to `0.001` would invent stock, so neither is acceptable.
 */
export function assertExactQuantity(quantity: number): number {
  const thousandths = Math.round(quantity * 1000);
  if (Math.abs(thousandths - quantity * 1000) > 1e-9) {
    throw new InventoryRuleError(
      "QUANTITY_NOT_EXACT",
      `Stock is recorded in thousandths of a unit; ${quantity} cannot be stored without rounding.`
    );
  }
  const exact = thousandths / 1000;
  if (!(exact > 0)) {
    throw new InventoryRuleError(
      "QUANTITY_NOT_POSITIVE",
      "A stock movement must record a quantity greater than zero."
    );
  }
  return exact;
}

/**
 * A unit that differs from the item's unit makes the balance meaningless: three
 * kilograms plus two litres is not five of anything. The movement is refused
 * rather than converted, because the conversion rate is a business decision this
 * system has no basis to assume.
 */
export function assertUnitMatches(unit: string | null | undefined, required: string): string {
  const supplied = typeof unit === "string" ? unit.trim() : "";
  if (supplied.length === 0) return required;
  if (supplied.toLowerCase() !== required.trim().toLowerCase()) {
    throw new InventoryRuleError(
      "UNIT_MISMATCH",
      `This item is held in ${required}; a movement recorded in ${supplied} cannot be added to its balance.`
    );
  }
  return required;
}

/**
 * A reconstruction must name what it was reconstructed from, or it is
 * indistinguishable from an observation once it is in the ledger.
 */
export function assertProvenanceIsTraceable(
  provenance: InventoryProvenance,
  sourceRef: string | null | undefined
): void {
  if (provenance === "PRIMARY") return;
  if (!sourceRef || sourceRef.trim().length === 0) {
    throw new InventoryRuleError(
      "PROVENANCE_NEEDS_SOURCE",
      `A ${provenance.toLowerCase()} movement must record the source it came from.`
    );
  }
}

/** Thousandths, so the caller stores exactly what was validated. */
export function normaliseReorderLevel(value: number | undefined | null): number | null {
  if (value === undefined || value === null) return null;
  return Math.round(value * 10 ** STOCK_SCALE) / 10 ** STOCK_SCALE;
}
