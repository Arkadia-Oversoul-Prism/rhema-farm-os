import { test } from "node:test";
import assert from "node:assert/strict";
import {
  InventoryRuleError,
  assertExactQuantity,
  assertProvenanceIsTraceable,
  assertUnitMatches,
  inventoryItemInput,
  inventoryMovementInput,
  normaliseReorderLevel
} from "../../src/lib/inventory-validation";
import { reorderStatus, signedQuantity, summariseStock, type MovementRow } from "../../src/lib/inventory-metrics";

function movement(overrides: Partial<MovementRow> = {}): MovementRow {
  return {
    kind: "RECEIPT",
    quantity: 10,
    verification: "PENDING",
    occurredAt: new Date("2026-12-01T09:00:00.000Z"),
    ...overrides
  };
}

test("the kind carries the sign, so a stored quantity is never negative", () => {
  assert.equal(signedQuantity("RECEIPT", 5), 5);
  assert.equal(signedQuantity("SURPLUS", 5), 5);
  assert.equal(signedQuantity("ISSUE", 5), -5);
  assert.equal(signedQuantity("ADJUSTMENT", 5), -5);
});

test("an unrecognised kind is a fault, not a zero movement", () => {
  assert.throws(() => signedQuantity("TRANSFER" as never, 5), /Unrecognised inventory movement kind/);
});

test("the balance is derived from the ledger and never stored", () => {
  const stock = summariseStock([
    movement({ kind: "RECEIPT", quantity: 10 }),
    movement({ kind: "ISSUE", quantity: 3 }),
    movement({ kind: "SURPLUS", quantity: 2 }),
    movement({ kind: "ADJUSTMENT", quantity: 1 })
  ]);
  assert.equal(stock.balance, 8);
  assert.equal(stock.movementCount, 4);
  assert.equal(stock.balanceBasis, "DERIVED_FROM_MOVEMENTS");
});

test("no movements is not the same fact as a counted zero", () => {
  const empty = summariseStock([]);
  assert.equal(empty.balance, 0);
  assert.equal(empty.balanceBasis, "NO_MOVEMENTS");
  assert.equal(empty.lastMovementAt, null);

  const counted = summariseStock([movement({ kind: "RECEIPT", quantity: 0.001 })]);
  assert.equal(counted.balanceBasis, "DERIVED_FROM_MOVEMENTS");
  assert.notEqual(counted.balance, 0);
});

test("thousandths sum exactly, so no phantom shortfall appears", () => {
  const stock = summariseStock([
    movement({ quantity: 0.1 }),
    movement({ quantity: 0.2 })
  ]);
  assert.equal(stock.balance, 0.3);
  assert.equal(reorderStatus(0.3, stock.balance).belowReorder, false);
});

test("a derived balance is not a confirmed balance", () => {
  const stock = summariseStock([
    movement({ quantity: 10, verification: "PENDING" }),
    movement({ quantity: 4, verification: "VERIFIED" }),
    movement({ kind: "ISSUE", quantity: 1, verification: "DISPUTED" })
  ]);
  assert.equal(stock.balance, 13);
  assert.equal(stock.verifiedBalance, 4);
  assert.equal(stock.verifiedMovementCount, 1);
  assert.equal(stock.pendingMovementCount, 1);
  assert.equal(stock.disputedMovementCount, 1);
});

test("no reorder policy is not a policy of zero", () => {
  const none = reorderStatus(null, 0);
  assert.equal(none.policy, "NONE");
  assert.equal(none.belowReorder, null);
  assert.equal(none.shortfall, null);

  const set = reorderStatus(12, 9);
  assert.equal(set.policy, "SET");
  assert.equal(set.belowReorder, true);
  assert.equal(set.shortfall, 3);

  const plenty = reorderStatus(12, 30);
  assert.equal(plenty.belowReorder, false);
  assert.equal(plenty.shortfall, 0);
});

test("stock is exact or refused, never rounded into existence", () => {
  assert.equal(assertExactQuantity(2.5), 2.5);
  assert.equal(assertExactQuantity(0.001), 0.001);
  assert.throws(() => assertExactQuantity(0.0004), (error: unknown) => {
    assert.ok(error instanceof InventoryRuleError);
    assert.equal(error.code, "QUANTITY_NOT_EXACT");
    return true;
  });
  assert.throws(() => assertExactQuantity(0), /greater than zero/);
});

test("a movement in another unit cannot join the balance", () => {
  assert.equal(assertUnitMatches(undefined, "kg"), "kg");
  assert.equal(assertUnitMatches("KG", "kg"), "kg");
  assert.throws(() => assertUnitMatches("litres", "kg"), (error: unknown) => {
    assert.ok(error instanceof InventoryRuleError);
    assert.equal(error.code, "UNIT_MISMATCH");
    return true;
  });
});

test("a reconstruction must name the source it came from", () => {
  assert.doesNotThrow(() => assertProvenanceIsTraceable("PRIMARY", null));
  for (const provenance of ["RECONSTRUCTED", "IMPORTED", "DERIVED"] as const) {
    assert.throws(() => assertProvenanceIsTraceable(provenance, null), (error: unknown) => {
      assert.ok(error instanceof InventoryRuleError);
      assert.equal(error.code, "PROVENANCE_NEEDS_SOURCE");
      return true;
    });
    assert.doesNotThrow(() => assertProvenanceIsTraceable(provenance, "RECON_09_inventory.csv"));
  }
});

test("reorder levels are stored to thousandths or dropped", () => {
  assert.equal(normaliseReorderLevel(undefined), null);
  assert.equal(normaliseReorderLevel(null), null);
  assert.equal(normaliseReorderLevel(12.3456), 12.346);
});

test("server-owned fields are rejected, not ignored", () => {
  const base = {
    divisionId: "div_1",
    name: "Layer feed",
    unit: "kg"
  };
  assert.doesNotThrow(() => inventoryItemInput.parse(base));
  // A client that tries to supply a balance must fail: there is no such field.
  assert.throws(() => inventoryItemInput.parse({ ...base, quantity: 40 }), /unrecognized key/i);
});

test("a movement cannot claim its own verification state or unit", () => {
  const base = {
    kind: "RECEIPT",
    quantity: 5,
    occurredAt: "2026-12-01T09:00:00.000Z",
    provenance: "PRIMARY"
  };
  assert.doesNotThrow(() => inventoryMovementInput.parse(base));
  assert.throws(() => inventoryMovementInput.parse({ ...base, verification: "VERIFIED" }), /unrecognized key/i);
  assert.throws(() => inventoryMovementInput.parse({ ...base, unit: "litres" }), /unrecognized key/i);
  assert.throws(() => inventoryMovementInput.parse({ ...base, quantity: -5 }), /greater than/);
});
