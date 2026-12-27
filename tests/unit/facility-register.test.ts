import test from "node:test";
import assert from "node:assert/strict";
import {
  describeCapacity,
  describeExtent,
  summariseFacilityExtent,
  type FacilityExtentRow
} from "../../src/lib/facility-metrics";
import {
  assertCapacityPair,
  facilityInput,
  facilityUpdateInput,
  maintenanceDecisionInput,
  maintenanceInput
} from "../../src/lib/facility-validation";

const row = (overrides: Partial<FacilityExtentRow> = {}): FacilityExtentRow => ({
  facilityType: "SHED",
  status: "OPERATIONAL",
  areaHectares: null,
  nominalCapacity: null,
  capacityUnit: null,
  ...overrides
});

test("an unrecorded area is unknown, never zero", () => {
  const summary = summariseFacilityExtent([
    row({ areaHectares: 2.5 }),
    row({ areaHectares: null }),
    row({ areaHectares: 0.25 })
  ]);

  assert.equal(summary.facilities, 3);
  assert.equal(summary.areaKnownHectares, 2.75);
  assert.equal(summary.areaUnknownCount, 1);

  // The defect this guards: treating the missing measurement as 0 would leave the
  // total unchanged but report three measured parcels instead of two.
  const zeroCoerced = summariseFacilityExtent([row({ areaHectares: 2.5 }), row({ areaHectares: 0 }), row({ areaHectares: 0.25 })]);
  assert.equal(zeroCoerced.areaKnownHectares, summary.areaKnownHectares);
  assert.equal(zeroCoerced.areaUnknownCount, 0);
  assert.notEqual(zeroCoerced.areaUnknownCount, summary.areaUnknownCount);
});

test("capacities in different units are never added together", () => {
  const summary = summariseFacilityExtent([
    row({ nominalCapacity: 500, capacityUnit: "birds" }),
    row({ nominalCapacity: 60, capacityUnit: "bags" }),
    row({ nominalCapacity: 20, capacityUnit: "birds" })
  ]);

  assert.deepEqual(summary.capacityByUnit, { birds: 520, bags: 60 });
  assert.equal(summary.capacityKnownCount, 3);
  assert.equal(summary.capacityUnknownCount, 0);
});

test("a capacity without a unit is counted as unknown, not aggregated", () => {
  const summary = summariseFacilityExtent([
    row({ nominalCapacity: 10, capacityUnit: null }),
    row({ nominalCapacity: 5, capacityUnit: "   " }),
    row({ nominalCapacity: 7, capacityUnit: "tonnes" })
  ]);

  assert.equal(summary.capacityKnownCount, 1);
  assert.equal(summary.capacityUnknownCount, 2);
  assert.deepEqual(summary.capacityByUnit, { tonnes: 7 });
});

test("register totals keep status and land parcel counts separate", () => {
  const summary = summariseFacilityExtent([
    row({ facilityType: "LAND_PARCEL", status: "OPERATIONAL" }),
    row({ facilityType: "LAND_PARCEL", status: "UNDER_MAINTENANCE" }),
    row({ facilityType: "POND", status: "DECOMMISSIONED" })
  ]);

  assert.equal(summary.landParcels, 2);
  assert.equal(summary.operational, 1);
  assert.equal(summary.underMaintenance, 1);
  assert.equal(summary.decommissioned, 1);
});

test("extent and capacity are described without inventing a value", () => {
  assert.equal(describeExtent(null), "not recorded");
  assert.equal(describeExtent(1.25), "1.25 ha");
  assert.equal(describeCapacity(null, "bags"), "not recorded");
  assert.equal(describeCapacity(12, null), "12 (unit not recorded)");
  assert.equal(describeCapacity(12, "bags"), "12 bags");
});

test("facility input rejects scope and provenance smuggling", () => {
  assert.throws(() => facilityInput.parse({ name: "Store", divisionId: "other" }), /Unrecognized key/i);
  assert.throws(() => facilityInput.parse({ name: "Store", verification: "VERIFIED" }), /Unrecognized key/i);
  assert.throws(() => facilityInput.parse({ name: "Store", facilityType: "CASTLE" }), /Invalid enum value/i);
  assert.throws(() => facilityInput.parse({ name: "  ", }), /too_small|at least/i);
  assert.throws(() => facilityInput.parse({ name: "Store", areaHectares: -1 }), /greater than 0/i);
});

test("facility input accepts a valid record and coerces numeric strings from forms", () => {
  const parsed = facilityInput.parse({
    name: "North shed",
    facilityType: "SHED",
    areaHectares: "1.5",
    nominalCapacity: "300",
    capacityUnit: "bags"
  });
  assert.equal(parsed.areaHectares, 1.5);
  assert.equal(parsed.nominalCapacity, 300);
});

test("a facility can be detached from its parent explicitly", () => {
  assert.equal(facilityUpdateInput.parse({ parentId: null }).parentId, null);
  assert.equal(facilityUpdateInput.parse({}).parentId, undefined);
});

test("maintenance records cannot arrive pre-verified", () => {
  assert.throws(
    () =>
      maintenanceInput.parse({
        kind: "REPAIR",
        performedAt: "2026-12-26",
        summary: "Pump replaced",
        verification: "VERIFIED"
      }),
    /Unrecognized key/i
  );
  assert.throws(() => maintenanceInput.parse({ kind: "REPAIR", summary: "x" }), /Required|Invalid input/i);
  assert.throws(
    () => maintenanceInput.parse({ kind: "PAINTING", performedAt: "2026-12-26", summary: "Painted" }),
    /Invalid enum value/i
  );
});

test("a management decision needs an evidence reference", () => {
  assert.throws(() => maintenanceDecisionInput.parse({ verification: "VERIFIED" }), /Required|Invalid input/i);
  assert.throws(
    () => maintenanceDecisionInput.parse({ verification: "VERIFIED", evidenceRef: "  " }),
    /at least|too_small/i
  );
  assert.throws(
    () => maintenanceDecisionInput.parse({ verification: "PENDING", evidenceRef: "invoice 42" }),
    /Invalid enum value/i
  );
  assert.equal(
    maintenanceDecisionInput.parse({ verification: "DISPUTED", evidenceRef: "photo 12" }).verification,
    "DISPUTED"
  );
});

test("capacity and unit must be stated together", () => {
  assert.throws(() => assertCapacityPair(10, null), /CAPACITY_UNIT_REQUIRED/);
  assert.throws(() => assertCapacityPair(null, "bags"), /CAPACITY_REQUIRED/);
  assert.throws(() => assertCapacityPair(undefined, "bags"), /CAPACITY_REQUIRED/);
  assert.doesNotThrow(() => assertCapacityPair(undefined, " "));
  assert.doesNotThrow(() => assertCapacityPair(null, null));
  assert.doesNotThrow(() => assertCapacityPair(undefined, undefined));
  assert.doesNotThrow(() => assertCapacityPair(10, "bags"));
});
