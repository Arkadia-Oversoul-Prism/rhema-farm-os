import { test } from "node:test";
import assert from "node:assert/strict";
import { isActiveCycle, summariseAquacultureUnits } from "../../src/lib/services/aquaculture";

const ended = new Date("2025-06-01T00:00:00.000Z");

test("active cycles are ACTIVE without an end date", () => {
  assert.equal(isActiveCycle({ status: "ACTIVE", endedAt: null }), true);
  assert.equal(isActiveCycle({ status: "ACTIVE", endedAt: ended }), false);
  assert.equal(isActiveCycle({ status: "COMPLETED", endedAt: ended }), false);
  assert.equal(isActiveCycle({ status: "ABORTED", endedAt: null }), false);
  assert.equal(isActiveCycle({ status: "PLANNED", endedAt: null }), false);
});

test("historical cohorts never inflate the active fish total", () => {
  const summary = summariseAquacultureUnits([
    {
      cycles: [
        { status: "ACTIVE", endedAt: null, cohorts: [{ currentQuantity: 100 }, { currentQuantity: 25 }] },
        { status: "COMPLETED", endedAt: ended, cohorts: [{ currentQuantity: 40 }] },
        { status: "ABORTED", endedAt: null, cohorts: [{ currentQuantity: 10 }] },
        { status: "PLANNED", endedAt: null, cohorts: [] },
        { status: "ACTIVE", endedAt: ended, cohorts: [{ currentQuantity: 7 }] }
      ]
    },
    { cycles: [{ status: "ACTIVE", endedAt: null, cohorts: [{ currentQuantity: 5 }] }] }
  ]);
  assert.equal(summary.activeFish, 130);
  assert.equal(summary.activeCycles, 2);
  assert.equal(summary.historicalCycles, 4);
  assert.equal(summary.historicalCohorts, 3);
});
