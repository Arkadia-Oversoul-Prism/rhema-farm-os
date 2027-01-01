import test from "node:test";
import assert from "node:assert/strict";
import {
  HarvestRuleError,
  assertProvenanceIsTraceable,
  describeProvenance,
  harvestInput,
  resolveQuantity
} from "../../src/lib/harvest-validation";
import { describeQuantity, summariseHarvests, type HarvestRow } from "../../src/lib/harvest-metrics";

const row = (overrides: Partial<HarvestRow> = {}): HarvestRow => ({
  provenance: "PRIMARY",
  verification: "VERIFIED",
  quantity: 10,
  quantityUnit: "kg",
  ...overrides
});

function ruleRejects(work: () => unknown, code: string) {
  assert.throws(work, (error: unknown) => {
    assert.ok(error instanceof HarvestRuleError, `expected HarvestRuleError, received ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

test("an unmeasured harvest is counted as unknown, never added as zero", () => {
  const measured = row({ quantity: 12.5 });
  const unmeasured = row({ quantity: null, quantityUnit: null });

  const summary = summariseHarvests([measured, unmeasured]);
  assert.equal(summary.records, 2);
  assert.equal(summary.measuredRecords, 1);
  assert.equal(summary.quantityUnknownCount, 1);
  assert.equal(summary.confirmedByUnit.kg, 12.5);

  // The defect this guards: coercing the missing measurement to 0 leaves the
  // total unchanged but reports two measured harvests instead of one.
  const zeroCoerced = summariseHarvests([measured, row({ quantity: 0 })]);
  assert.equal(zeroCoerced.confirmedByUnit.kg, summary.confirmedByUnit.kg);
  assert.equal(zeroCoerced.measuredRecords, 2);
  assert.notEqual(zeroCoerced.measuredRecords, summary.measuredRecords);
});

test("quantities in different units are never added together", () => {
  const summary = summariseHarvests([
    row({ quantity: 30, quantityUnit: "kg" }),
    row({ quantity: 12, quantityUnit: "head" }),
    row({ quantity: 5, quantityUnit: "kg" })
  ]);

  assert.deepEqual(summary.confirmedByUnit, { kg: 35, head: 12 });
  assert.equal(summary.measuredRecords, 3);
});

test("a reconstruction is recorded but never reported as production", () => {
  const summary = summariseHarvests([
    row({ quantity: 100, provenance: "PRIMARY" }),
    row({ quantity: 400, provenance: "RECONSTRUCTED" }),
    row({ quantity: 50, provenance: "IMPORTED" }),
    row({ quantity: 25, provenance: "DERIVED" })
  ]);

  assert.equal(summary.recordedByUnit.kg, 575);
  assert.equal(summary.primaryByUnit.kg, 100);
  assert.equal(summary.confirmedByUnit.kg, 100, "only primary, human-confirmed harvests are production");
  assert.deepEqual(summary.provenanceCounts, { PRIMARY: 1, RECONSTRUCTED: 1, IMPORTED: 1, DERIVED: 1 });
});

test("a primary harvest awaiting a human decision is not yet production", () => {
  const summary = summariseHarvests([
    row({ quantity: 40, verification: "PENDING" }),
    row({ quantity: 60, verification: "DISPUTED" })
  ]);

  assert.equal(summary.primaryByUnit.kg, 100);
  assert.equal(summary.confirmedByUnit.kg, undefined, "nothing is confirmed until a human decides");
  assert.equal(summary.awaitingDecisionCount, 1);
});

test("a quantity is only a measurement when it carries both a value and a unit", () => {
  assert.deepEqual(resolveQuantity({ quantity: 4.5, quantityUnit: "kg" }), {
    quantity: 4.5,
    quantityUnit: "kg",
    quantityStatus: "MEASURED"
  });
  assert.deepEqual(resolveQuantity({ quantity: 4.5, quantityUnit: " kg " }), {
    quantity: 4.5,
    quantityUnit: "kg",
    quantityStatus: "MEASURED"
  });
  assert.deepEqual(resolveQuantity({ quantity: 4.5, quantityUnit: "kg", quantityStatus: "ESTIMATED" }), {
    quantity: 4.5,
    quantityUnit: "kg",
    quantityStatus: "ESTIMATED"
  });
  assert.deepEqual(resolveQuantity({}), { quantity: null, quantityUnit: null, quantityStatus: "UNKNOWN" });

  ruleRejects(() => resolveQuantity({ quantity: 4.5 }), "UNIT_REQUIRED");
  ruleRejects(() => resolveQuantity({ quantityUnit: "kg" }), "UNIT_WITHOUT_QUANTITY");
  ruleRejects(() => resolveQuantity({ quantityStatus: "MEASURED" }), "QUANTITY_REQUIRED");
  ruleRejects(() => resolveQuantity({ quantity: 0.5, quantityUnit: "kg", quantityStatus: "UNKNOWN" }), "QUANTITY_CONTRADICTS_STATUS");
});

test("a reconstruction must name the record it came from", () => {
  assert.doesNotThrow(() => assertProvenanceIsTraceable("PRIMARY", null));
  assert.doesNotThrow(() => assertProvenanceIsTraceable("RECONSTRUCTED", "RECON_09_harvests_and_sales.csv#row-12"));
  for (const provenance of ["RECONSTRUCTED", "IMPORTED", "DERIVED"] as const) {
    ruleRejects(() => assertProvenanceIsTraceable(provenance, null), "SOURCE_REF_REQUIRED");
    ruleRejects(() => assertProvenanceIsTraceable(provenance, "   "), "SOURCE_REF_REQUIRED");
  }
});

test("the request cannot pre-confirm its own record", () => {
  const base = {
    divisionId: "div-1",
    product: "Catfish",
    harvestedAt: "2026-12-01T08:00:00.000Z",
    provenance: "PRIMARY",
    quantity: 10,
    quantityUnit: "kg"
  };

  assert.doesNotThrow(() => harvestInput.parse(base));
  for (const smuggled of [{ verification: "VERIFIED" }, { decidedById: "user-1" }, { recordedById: "user-1" }]) {
    assert.throws(() => harvestInput.parse({ ...base, ...smuggled }), /Unrecognized key|unrecognized/i);
  }
});

test("provenance is described in words a reader can act on", () => {
  assert.match(describeProvenance("PRIMARY"), /at the time of the harvest/);
  assert.match(describeProvenance("RECONSTRUCTED"), /after the fact/);
  assert.equal(describeQuantity(null, "kg"), "not measured");
  assert.equal(describeQuantity(2.5, "kg"), "2.5 kg");
});
