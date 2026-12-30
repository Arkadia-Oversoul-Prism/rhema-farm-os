/**
 * Procurement derivation. Nothing here reads or writes the database: given the ordered
 * quantities and the ledger rows that name each line, it answers what has arrived and
 * what is still outstanding. The order therefore cannot hold a "received" figure that
 * disagrees with the stock it produced.
 */

const MONEY_SCALE = 2;

function money(value: number): number {
  return Math.round(value * 10 ** MONEY_SCALE) / 10 ** MONEY_SCALE;
}

export type LineProgress = {
  orderedQuantity: number;
  receivedQuantity: number;
  remainingQuantity: number;
  /** True only when the ledger accounts for the whole ordered quantity. */
  fullyReceived: boolean;
  /** A receipt is refused before it can happen; this reports history that already did. */
  overReceived: boolean;
};

export function lineProgress(orderedQuantity: number, receivedQuantity: number): LineProgress {
  const remaining = orderedQuantity - receivedQuantity;
  return {
    orderedQuantity,
    receivedQuantity,
    remainingQuantity: remaining > 0 ? money3(remaining) : 0,
    fullyReceived: receivedQuantity >= orderedQuantity - 1e-9,
    overReceived: receivedQuantity > orderedQuantity + 1e-9
  };
}

function money3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export type LineInput = {
  orderedQuantity: number;
  receivedQuantity: number;
  unitPrice: number;
};

export type OrderProgress = {
  lineCount: number;
  /**
   * `null` when the order has no lines. A total of nothing is not a total of zero: an
   * order with no lines has an unknown value, not a value the farm has agreed to pay.
   */
  orderedValue: number | null;
  receivedValue: number;
  fullyReceived: boolean;
  partiallyReceived: boolean;
  outstandingLineCount: number;
};

export function orderProgress(lines: LineInput[]): OrderProgress {
  if (lines.length === 0) {
    return {
      lineCount: 0,
      orderedValue: null,
      receivedValue: 0,
      fullyReceived: false,
      partiallyReceived: false,
      outstandingLineCount: 0
    };
  }

  let orderedValue = 0;
  let receivedValue = 0;
  let outstanding = 0;
  for (const line of lines) {
    orderedValue += money(line.orderedQuantity * line.unitPrice);
    receivedValue += money(line.receivedQuantity * line.unitPrice);
    if (line.receivedQuantity < line.orderedQuantity - 1e-9) outstanding += 1;
  }

  return {
    lineCount: lines.length,
    orderedValue: money(orderedValue),
    receivedValue: money(receivedValue),
    fullyReceived: outstanding === 0,
    partiallyReceived: outstanding > 0 && receivedValue > 0,
    outstandingLineCount: outstanding
  };
}

/**
 * Receipts move an approved order to `COMPLETED` and nothing else. Status is never
 * overloaded with partiality: a partly delivered order is still `APPROVED` and reports
 * `partiallyReceived` from the ledger, so the status keeps meaning "authorised to buy".
 */
export type OrderStatus = "PLANNED" | "PENDING" | "APPROVED" | "REJECTED" | "ABORTED" | "COMPLETED";

export function statusAfterReceipt(current: OrderStatus, progress: OrderProgress): OrderStatus {
  if (current === "APPROVED" && progress.fullyReceived) return "COMPLETED";
  return current;
}
