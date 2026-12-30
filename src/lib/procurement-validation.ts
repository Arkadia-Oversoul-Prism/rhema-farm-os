import { z } from "zod";

export const ORDER_DECISIONS = ["APPROVE", "REJECT"] as const;
export const ENGAGEMENT_DECISIONS = ["SUSPEND", "RESTORE"] as const;

export type OrderDecision = (typeof ORDER_DECISIONS)[number];
export type EngagementDecision = (typeof ENGAGEMENT_DECISIONS)[number];

/** Statuses a purchase order may be in when a receipt arrives. */
export const RECEIVABLE_STATUSES = ["APPROVED"] as const;

const optionalText = (max: number) => z.string().trim().max(max).optional();

/**
 * `strict()` everywhere: `currency`, `status`, `requestedById`, `decidedById` and the
 * received quantities are server-owned. A caller that supplies them is rejected rather
 * than quietly ignored, so a client cannot create an order that is already approved or
 * an order that claims stock arrived.
 */
export const engagementInput = z
  .object({
    divisionId: z.string().min(1),
    supplierId: z.string().min(1),
    accountRef: optionalText(60),
    paymentTermsDays: z.coerce.number().int().min(0).max(365).optional(),
    notes: optionalText(500)
  })
  .strict();

export const engagementDecisionInput = z
  .object({
    decision: z.enum(ENGAGEMENT_DECISIONS),
    reason: z.string().trim().min(3).max(200)
  })
  .strict();

export const purchaseOrderLineInput = z
  .object({
    inventoryItemId: z.string().min(1).optional(),
    description: z.string().trim().min(1).max(200),
    quantity: z.coerce.number().positive().max(100000000),
    unit: z.string().trim().min(1).max(20),
    unitPrice: z.coerce.number().positive().max(100000000),
    notes: optionalText(500)
  })
  .strict();

export const purchaseOrderInput = z
  .object({
    divisionId: z.string().min(1),
    engagementId: z.string().min(1),
    reference: z.string().trim().min(1).max(40),
    expectedAt: z.string().optional(),
    notes: optionalText(500),
    lines: z.array(purchaseOrderLineInput).min(1).max(50)
  })
  .strict();

export const orderDecisionInput = z
  .object({
    decision: z.enum(ORDER_DECISIONS),
    reason: optionalText(200)
  })
  .strict();

export const abortInput = z
  .object({
    reason: z.string().trim().min(3).max(200)
  })
  .strict();

export const receiptInput = z
  .object({
    receivedAt: z.string().optional(),
    notes: optionalText(500),
    lines: z
      .array(
        z
          .object({
            lineId: z.string().min(1),
            quantity: z.coerce.number().positive().max(100000000)
          })
          .strict()
      )
      .min(1)
      .max(50)
  })
  .strict();

export class ProcurementRuleError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ProcurementRuleError";
    this.code = code;
  }
}

/** DECIMAL(14,3) stores thousandths. A finer quantity would be rounded on the way in. */
const QUANTITY_SCALE = 3;
/** DECIMAL(14,2) stores hundredths. A price with fractions of a cent cannot be stored. */
const MONEY_SCALE = 2;

function assertExact(value: number, scale: number, code: string, what: string): number {
  const factor = 10 ** scale;
  const scaled = Math.round(value * factor);
  if (Math.abs(scaled - value * factor) > 1e-9) {
    throw new ProcurementRuleError(
      code,
      `${what} is stored to ${scale} decimal places; ${value} cannot be recorded without rounding.`
    );
  }
  return scaled / factor;
}

/**
 * An ordered quantity is exact or refused. Rounding `0.0004` to `0.000` would record a
 * line for nothing; rounding up would order stock the farm did not ask for.
 */
export function assertExactOrderedQuantity(quantity: number): number {
  const exact = assertExact(quantity, QUANTITY_SCALE, "QUANTITY_NOT_EXACT", "An ordered quantity");
  if (!(exact > 0)) {
    throw new ProcurementRuleError("QUANTITY_NOT_POSITIVE", "A purchase order line must order more than zero.");
  }
  return exact;
}

/**
 * A unit price is exact or refused, for the same reason: a price that cannot be stored
 * exactly is a price the order total would misstate.
 */
export function assertExactUnitPrice(price: number): number {
  const exact = assertExact(price, MONEY_SCALE, "PRICE_NOT_EXACT", "A unit price");
  if (!(exact > 0)) {
    throw new ProcurementRuleError("PRICE_NOT_POSITIVE", "A unit price must be greater than zero.");
  }
  return exact;
}

/** Thousandths, so the caller stores exactly what was validated. */
export function normaliseOrderedQuantity(quantity: number): number {
  return Math.round(quantity * 10 ** QUANTITY_SCALE) / 10 ** QUANTITY_SCALE;
}

export function normaliseUnitPrice(price: number): number {
  return Math.round(price * 10 ** MONEY_SCALE) / 10 ** MONEY_SCALE;
}

export type Transition = { from: readonly string[]; to: string; verb: string };

/**
 * A status change is declared, not inferred. An order cannot reach `APPROVED` from
 * `REJECTED` or be approved twice, and a refusal names the state it found.
 */
export function assertTransition(current: string, transition: Transition): void {
  if (transition.from.includes(current)) return;
  throw new ProcurementRuleError(
    "ILLEGAL_TRANSITION",
    `This order cannot be ${transition.verb} while it is ${current}; it must be ${transition.from.join(" or ")}.`
  );
}

/**
 * The person who raised an order is not the person who approves it. Same rule the
 * harvest decision and the post-production sign-off use: a single actor must not both
 * propose a commitment and authorise it.
 */
export function assertSeparateDecider(requesterId: string | null, deciderId: string): void {
  if (requesterId && requesterId === deciderId) {
    throw new ProcurementRuleError(
      "SELF_APPROVAL",
      "The person who raised this order cannot approve or reject it."
    );
  }
}

/**
 * A receipt cannot exceed what is still outstanding. Over-receipt is refused rather
 * than clamped, because a delivery of more than was ordered is a discrepancy somebody
 * has to resolve, not a number to quietly cap.
 */
export function assertReceiptWithinOrder(ordered: number, alreadyReceived: number, receiving: number): void {
  const remaining = ordered - alreadyReceived;
  if (receiving > remaining + 1e-9) {
    throw new ProcurementRuleError(
      "OVER_RECEIPT",
      `Only ${remaining} is still outstanding on this line; ${receiving} cannot be received.`
    );
  }
}

/** A rejection must say why; an approval may. */
export function assertDecisionReason(decision: OrderDecision, reason: string | undefined): void {
  if (decision === "REJECT" && (!reason || reason.trim().length < 3)) {
    throw new ProcurementRuleError(
      "REASON_REQUIRED",
      "A rejected purchase order must record the reason it was rejected."
    );
  }
}

/**
 * Receiving stock is only possible where the line names an inventory item. A line for
 * a service (haulage, inspection) has nothing to add to a balance, and inventing an
 * item for it would put a fiction in the ledger.
 */
export function assertLineIsReceivable(description: string, inventoryItemId: string | null): string {
  if (!inventoryItemId) {
    throw new ProcurementRuleError(
      "LINE_NOT_RECEIVABLE",
      `"${description}" is not linked to an inventory item, so a receipt against it cannot change stock.`
    );
  }
  return inventoryItemId;
}
