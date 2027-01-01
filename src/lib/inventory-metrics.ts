import {
  DECREASING_KINDS,
  INCREASING_KINDS,
  type InventoryMovementKind
} from "./inventory-validation";

export type InventoryVerification = "PENDING" | "VERIFIED" | "DISPUTED";

export type MovementRow = {
  kind: InventoryMovementKind;
  quantity: number;
  verification: InventoryVerification;
  occurredAt: Date;
};

export type StockSummary = {
  /** Everything recorded, verified or not. */
  balance: number;
  /** Only movements a human confirmed. A derived balance is not a confirmed one. */
  verifiedBalance: number;
  movementCount: number;
  verifiedMovementCount: number;
  pendingMovementCount: number;
  disputedMovementCount: number;
  lastMovementAt: string | null;
  /**
   * `NO_MOVEMENTS` means the item has never moved, so its balance of zero is an
   * absence of records rather than a count of nothing. The two are different
   * facts and an operator needs to be able to tell them apart.
   */
  balanceBasis: "NO_MOVEMENTS" | "DERIVED_FROM_MOVEMENTS";
};

export type ReorderStatus = {
  policy: "NONE" | "SET";
  /** `null` when no policy is set. No policy is not a policy of "fine". */
  belowReorder: boolean | null;
  shortfall: number | null;
};

const SCALE = 1000;

function toThousandths(value: number): number {
  return Math.round(value * SCALE);
}

function fromThousandths(value: number): number {
  return value / SCALE;
}

/**
 * The sign lives in the kind, so a movement is never both a receipt and an issue.
 * Summing in thousandths keeps `0.1 + 0.2` from reporting stock the farm does not
 * hold; a float remainder would show up as a permanent phantom shortfall.
 */
export function signedQuantity(kind: InventoryMovementKind, quantity: number): number {
  if (INCREASING_KINDS.includes(kind)) return quantity;
  if (DECREASING_KINDS.includes(kind)) return -quantity;
  // An unknown kind is a bug in the enum, not a zero movement: throwing keeps it
  // from being silently summed as nothing.
  throw new Error(`Unrecognised inventory movement kind: ${String(kind)}`);
}

export function summariseStock(movements: MovementRow[]): StockSummary {
  let total = 0;
  let verifiedTotal = 0;
  let verifiedMovementCount = 0;
  let pendingMovementCount = 0;
  let disputedMovementCount = 0;
  let lastMovementAt: Date | null = null;

  for (const movement of movements) {
    const delta = toThousandths(signedQuantity(movement.kind, movement.quantity));
    total += delta;
    if (movement.verification === "VERIFIED") {
      verifiedTotal += delta;
      verifiedMovementCount += 1;
    } else if (movement.verification === "DISPUTED") {
      disputedMovementCount += 1;
    } else {
      pendingMovementCount += 1;
    }
    if (!lastMovementAt || movement.occurredAt.getTime() > lastMovementAt.getTime()) {
      lastMovementAt = movement.occurredAt;
    }
  }

  return {
    balance: fromThousandths(total),
    verifiedBalance: fromThousandths(verifiedTotal),
    movementCount: movements.length,
    verifiedMovementCount,
    pendingMovementCount,
    disputedMovementCount,
    lastMovementAt: lastMovementAt ? lastMovementAt.toISOString() : null,
    balanceBasis: movements.length === 0 ? "NO_MOVEMENTS" : "DERIVED_FROM_MOVEMENTS"
  };
}

export function reorderStatus(reorderLevel: number | null, balance: number): ReorderStatus {
  if (reorderLevel === null) {
    return { policy: "NONE", belowReorder: null, shortfall: null };
  }
  const shortfall = toThousandths(reorderLevel) - toThousandths(balance);
  return {
    policy: "SET",
    belowReorder: shortfall > 0,
    shortfall: shortfall > 0 ? fromThousandths(shortfall) : 0
  };
}
