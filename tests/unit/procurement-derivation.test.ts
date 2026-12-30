import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ProcurementRuleError,
  abortInput,
  assertDecisionReason,
  assertExactOrderedQuantity,
  assertExactUnitPrice,
  assertLineIsReceivable,
  assertReceiptWithinOrder,
  assertSeparateDecider,
  assertTransition,
  orderDecisionInput,
  purchaseOrderInput
} from "../../src/lib/procurement-validation";
import { lineProgress, orderProgress, statusAfterReceipt } from "../../src/lib/procurement-metrics";

function ruleError(work: () => unknown, code: string) {
  assert.throws(work, (error: unknown) => {
    assert.ok(error instanceof ProcurementRuleError, `expected a rule rejection, saw ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

test("an ordered quantity is stored exactly or refused, never rounded", () => {
  assert.equal(assertExactOrderedQuantity(12.5), 12.5);
  ruleError(() => assertExactOrderedQuantity(0.0004), "QUANTITY_NOT_EXACT");
  ruleError(() => assertExactOrderedQuantity(0), "QUANTITY_NOT_POSITIVE");
});

test("a unit price is stored to the cent or refused", () => {
  assert.equal(assertExactUnitPrice(19.99), 19.99);
  ruleError(() => assertExactUnitPrice(19.999), "PRICE_NOT_EXACT");
  ruleError(() => assertExactUnitPrice(0), "PRICE_NOT_POSITIVE");
});

test("an order with no lines has an unknown value, not a value of zero", () => {
  const progress = orderProgress([]);
  assert.equal(progress.orderedValue, null);
  assert.equal(progress.receivedValue, 0);
  assert.equal(progress.fullyReceived, false);
  assert.equal(progress.lineCount, 0);
});

test("an order total is the sum of its lines, rounded to the cent", () => {
  const progress = orderProgress([
    { orderedQuantity: 3, receivedQuantity: 0, unitPrice: 10.005 },
    { orderedQuantity: 1, receivedQuantity: 0, unitPrice: 0.1 }
  ]);
  assert.equal(progress.orderedValue, 30.12);
  assert.equal(progress.outstandingLineCount, 2);
  assert.equal(progress.fullyReceived, false);
});

test("a partly delivered order reports what is outstanding on each line", () => {
  const line = lineProgress(10, 4);
  assert.equal(line.receivedQuantity, 4);
  assert.equal(line.remainingQuantity, 6);
  assert.equal(line.fullyReceived, false);
});

test("a fully received line has nothing outstanding and no negative remainder", () => {
  const line = lineProgress(10, 10);
  assert.equal(line.remainingQuantity, 0);
  assert.equal(line.fullyReceived, true);
  assert.equal(line.overReceived, false);
});

test("an order is only complete when every line is fully received", () => {
  const partial = orderProgress([
    { orderedQuantity: 10, receivedQuantity: 10, unitPrice: 1 },
    { orderedQuantity: 5, receivedQuantity: 0, unitPrice: 1 }
  ]);
  assert.equal(partial.fullyReceived, false);
  assert.equal(partial.partiallyReceived, true);
  assert.equal(partial.outstandingLineCount, 1);

  const complete = orderProgress([{ orderedQuantity: 5, receivedQuantity: 5, unitPrice: 1 }]);
  assert.equal(complete.fullyReceived, true);
});

test("receipts complete an approved order and never move any other status", () => {
  const complete = orderProgress([{ orderedQuantity: 2, receivedQuantity: 2, unitPrice: 1 }]);
  const partial = orderProgress([{ orderedQuantity: 2, receivedQuantity: 1, unitPrice: 1 }]);
  assert.equal(statusAfterReceipt("APPROVED", complete), "COMPLETED");
  assert.equal(statusAfterReceipt("APPROVED", partial), "APPROVED");
  assert.equal(statusAfterReceipt("PLANNED", complete), "PLANNED");
  assert.equal(statusAfterReceipt("ABORTED", complete), "ABORTED");
});

test("an order can only be submitted from the planned state", () => {
  const transition = { from: ["PLANNED"], to: "PENDING", verb: "submitted" } as const;
  assert.doesNotThrow(() => assertTransition("PLANNED", transition));
  ruleError(() => assertTransition("APPROVED", transition), "ILLEGAL_TRANSITION");
});

test("an order cannot be received against before it is approved", () => {
  const transition = { from: ["APPROVED"], to: "COMPLETED", verb: "received against" } as const;
  ruleError(() => assertTransition("PENDING", transition), "ILLEGAL_TRANSITION");
  assert.doesNotThrow(() => assertTransition("APPROVED", transition));
});

test("the person who raised an order cannot approve it", () => {
  assert.doesNotThrow(() => assertSeparateDecider("user-a", "user-b"));
  assert.doesNotThrow(() => assertSeparateDecider(null, "user-b"));
  ruleError(() => assertSeparateDecider("user-a", "user-a"), "SELF_APPROVAL");
});

test("a rejection must record a reason; an approval need not", () => {
  ruleError(() => assertDecisionReason("REJECT", undefined), "REASON_REQUIRED");
  ruleError(() => assertDecisionReason("REJECT", "  "), "REASON_REQUIRED");
  assert.doesNotThrow(() => assertDecisionReason("REJECT", "Price above the agreed rate."));
  assert.doesNotThrow(() => assertDecisionReason("APPROVE", undefined));
});

test("over-receipt is refused rather than clamped to what was ordered", () => {
  assert.doesNotThrow(() => assertReceiptWithinOrder(10, 4, 6));
  ruleError(() => assertReceiptWithinOrder(10, 4, 6.5), "OVER_RECEIPT");
  ruleError(() => assertReceiptWithinOrder(10, 10, 1), "OVER_RECEIPT");
});

test("a line that names no inventory item cannot be received into stock", () => {
  assert.equal(assertLineIsReceivable("Diesel", "item-1"), "item-1");
  ruleError(() => assertLineIsReceivable("Haulage", null), "LINE_NOT_RECEIVABLE");
});

test("a client cannot declare the server-owned fields of an order", () => {
  const base = {
    divisionId: "div-1",
    engagementId: "eng-1",
    reference: "PO-1",
    lines: [{ description: "Diesel", quantity: 10, unit: "L", unitPrice: 1.5 }]
  };
  assert.doesNotThrow(() => purchaseOrderInput.parse(base));

  // `currency` and `status` are decided by the server; a client that supplies them is
  // rejected rather than quietly ignored, so an order cannot be born approved.
  assert.throws(() => purchaseOrderInput.parse({ ...base, currency: "USD" }));
  assert.throws(() => purchaseOrderInput.parse({ ...base, status: "APPROVED" }));
  assert.throws(() => purchaseOrderInput.parse({ ...base, lines: [] }));
});

test("an approval decision carries no free-text requirement but an abort must explain itself", () => {
  assert.doesNotThrow(() => orderDecisionInput.parse({ decision: "APPROVE" }));
  assert.throws(() => orderDecisionInput.parse({ decision: "MAYBE" }));
  assert.throws(() => abortInput.parse({ reason: "" }));
  assert.doesNotThrow(() => abortInput.parse({ reason: "Supplier withdrew the quote." }));
});
