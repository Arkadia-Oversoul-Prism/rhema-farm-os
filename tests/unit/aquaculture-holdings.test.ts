import { test } from "node:test";
import assert from "node:assert/strict";
import { holdingsSnapshotInput } from "../../src/lib/services/aquaculture-holdings";

const base = {
  divisionId: "division-a",
  asOf: "2026-12-26",
  source: { description: "Praise holdings sheet", reportedBy: "Praise" }
};

test("snapshot validation preserves estimated multi-pond cohort placements", () => {
  const parsed = holdingsSnapshotInput.parse({
    ...base,
    holdings: [
      { unitId: "pond-6", state: "PRESENT", cohortLabel: "Hatch 1.6", stage: "FINGERLING", quantity: 1000, quantityStatus: "ESTIMATED" },
      { unitId: "pond-7", state: "PRESENT", cohortLabel: "Hatch 1.6", stage: "JUVENILE", quantity: 1000, quantityStatus: "ESTIMATED" }
    ]
  });
  assert.equal(parsed.holdings.length, 2);
  assert.equal(parsed.holdings[0].quantityStatus, "ESTIMATED");
  assert.equal(parsed.holdings[1].cohortLabel, parsed.holdings[0].cohortLabel);
});

test("present holdings reject missing or unknown quantities", () => {
  const missing = holdingsSnapshotInput.safeParse({
    ...base,
    holdings: [{ unitId: "pond-6", state: "PRESENT", cohortLabel: "Hatch 1.6" }]
  });
  assert.equal(missing.success, false);
});

test("empty holdings cannot carry a cohort or positive count", () => {
  const invalid = holdingsSnapshotInput.safeParse({
    ...base,
    holdings: [{ unitId: "pond-1", state: "EMPTY", cohortLabel: "Hatch 1.6", quantity: 1 }]
  });
  assert.equal(invalid.success, false);
  const valid = holdingsSnapshotInput.parse({
    ...base,
    holdings: [{ unitId: "pond-1", state: "EMPTY" }]
  });
  assert.equal(valid.holdings[0].state, "EMPTY");
});

test("unknown holdings do not accept a fabricated quantity", () => {
  const parsed = holdingsSnapshotInput.safeParse({
    ...base,
    holdings: [{ unitId: "pond-1", state: "UNKNOWN", quantity: 0 }]
  });
  assert.equal(parsed.success, false);
});
