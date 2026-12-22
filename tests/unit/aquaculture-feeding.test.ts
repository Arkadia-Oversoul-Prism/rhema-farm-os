import { test } from "node:test";
import assert from "node:assert/strict";
import { summariseFeedingByDay } from "../../src/lib/services/aquaculture";

test("daily totals are derived from individual feeding events", () => {
  const totals = summariseFeedingByDay([
    { fedAt: "2026-03-01T07:00:00.000Z", quantity: 2.5, quantityUnit: "kg" },
    { fedAt: "2026-03-01T17:00:00.000Z", quantity: 1.5, quantityUnit: "kg" },
    { fedAt: "2026-03-02T07:00:00.000Z", quantity: 3, quantityUnit: "kg" }
  ]);
  assert.deepEqual(totals, [
    { date: "2026-03-02", unit: "kg", quantity: 3 },
    { date: "2026-03-01", unit: "kg", quantity: 4 }
  ]);
});

test("quantities measured in different units are never merged", () => {
  const totals = summariseFeedingByDay([
    { fedAt: "2026-03-01T07:00:00.000Z", quantity: 2, quantityUnit: "kg" },
    { fedAt: "2026-03-01T07:30:00.000Z", quantity: 500, quantityUnit: "g" }
  ]);
  assert.equal(totals.length, 2);
  const kg = totals.find((row) => row.unit === "kg");
  const grams = totals.find((row) => row.unit === "g");
  assert.equal(kg?.quantity, 2);
  assert.equal(grams?.quantity, 500);
});

test("not-fed events contribute no implied consumption", () => {
  const totals = summariseFeedingByDay([
    { fedAt: "2026-03-01T07:00:00.000Z", quantity: 0, quantityUnit: "kg" },
    { fedAt: "2026-03-01T17:00:00.000Z", quantity: 1.25, quantityUnit: "kg" }
  ]);
  assert.deepEqual(totals, [{ date: "2026-03-01", unit: "kg", quantity: 1.25 }]);
});

test("floating point totals are rounded to three decimals", () => {
  const totals = summariseFeedingByDay([
    { fedAt: "2026-03-01T07:00:00.000Z", quantity: 0.1, quantityUnit: "kg" },
    { fedAt: "2026-03-01T08:00:00.000Z", quantity: 0.2, quantityUnit: "kg" }
  ]);
  assert.equal(totals[0].quantity, 0.3);
});
