import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { prisma } from "../../src/lib/db";
import { ZodError } from "zod";
import { ApiError } from "../../src/lib/errors";
import * as facilities from "../../src/lib/services/facilities";
import type { Actor } from "../../src/lib/permissions";

const FAILURE_FUNCTION = "rhema_test_fail_facility_audit_fn";
const FAILURE_TRIGGER = "rhema_test_fail_facility_audit_trg";

let admin: Actor;
let manager: Actor;
let executive: Actor;
let divisionA: string;
let divisionB: string;

/**
 * Input validation surfaces as a ZodError at the service boundary and as a 400
 * from the HTTP layer, so both shapes stand for the same rejection.
 */
async function rejected(promise: Promise<unknown>, status: number, pattern?: RegExp) {
  await assert.rejects(promise, (error: unknown) => {
    if (error instanceof ZodError) {
      assert.equal(status, 400, `input was rejected but the expected status was ${status}`);
      if (pattern) {
        const joined = error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ");
        assert.match(joined, pattern);
      }
      return true;
    }
    assert.ok(error instanceof ApiError, `expected ApiError, received ${String(error)}`);
    assert.equal(error.status, status);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

async function auditActionsFor(entityId: string): Promise<string[]> {
  const rows = await prisma.auditEvent.findMany({ where: { entityId }, orderBy: { createdAt: "asc" } });
  return rows.map((row) => row.action);
}

before(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for the atomicity tests.");
  execFileSync("npx", ["prisma", "migrate", "reset", "--force", "--skip-generate", "--skip-seed"], {
    env: process.env,
    stdio: "pipe"
  });

  const org = await prisma.organisation.create({ data: { name: "Facility Test Farm", currency: "NGN" } });
  const a = await prisma.division.create({ data: { orgId: org.id, name: "Livestock", code: "LIV" } });
  const b = await prisma.division.create({ data: { orgId: org.id, name: "Aquaculture", code: "AQU" } });
  divisionA = a.id;
  divisionB = b.id;

  const adminUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Facility Admin",
      email: "facility-admin@test.local",
      passwordHash: "not-used-in-tests",
      role: "ADMIN",
      canAccessRecipes: true,
      canAccessFinance: true
    }
  });
  const managerUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Facility Manager",
      email: "facility-manager@test.local",
      passwordHash: "not-used-in-tests",
      role: "OPERATIONS_MANAGER",
      divisionAccess: { create: [{ divisionId: divisionA, level: "WRITE" }] }
    }
  });
  const executiveUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Facility Executive",
      email: "facility-executive@test.local",
      passwordHash: "not-used-in-tests",
      role: "EXECUTIVE"
    }
  });

  admin = { id: adminUser.id, orgId: adminUser.orgId, name: adminUser.name, role: "ADMIN", canAccessRecipes: true, canAccessFinance: true };
  manager = {
    id: managerUser.id,
    orgId: managerUser.orgId,
    name: managerUser.name,
    role: "OPERATIONS_MANAGER",
    canAccessRecipes: false,
    canAccessFinance: false
  };
  executive = {
    id: executiveUser.id,
    orgId: executiveUser.orgId,
    name: executiveUser.name,
    role: "EXECUTIVE",
    canAccessRecipes: false,
    canAccessFinance: false
  };
});

after(async () => {
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${FAILURE_TRIGGER} ON "AuditEvent";`).catch(() => undefined);
  await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${FAILURE_FUNCTION}();`).catch(() => undefined);
  await prisma.$disconnect();
});

test("records a land parcel with its measured attributes and audits the write", async () => {
  const parcel = await facilities.createFacility(admin, divisionA, {
    name: "North parcel",
    facilityType: "LAND_PARCEL",
    areaHectares: 2.5,
    notes: "Bounded by the stream"
  });

  assert.equal(parcel.facilityType, "LAND_PARCEL");
  assert.equal(parcel.status, "OPERATIONAL");
  assert.equal(Number(parcel.areaHectares), 2.5);
  assert.equal(parcel.nominalCapacity, null);
  assert.deepEqual(await auditActionsFor(parcel.id), ["facility.create"]);
});

test("an unrecorded extent stays unknown in the register instead of becoming zero", async () => {
  const measured = await facilities.createFacility(manager, divisionA, {
    name: "Measured yard",
    facilityType: "LAND_PARCEL",
    areaHectares: 1.25
  });
  const unmeasured = await facilities.createFacility(manager, divisionA, {
    name: "Unmeasured yard",
    facilityType: "LAND_PARCEL"
  });

  const register = await facilities.listFacilityRegister(manager, divisionA);
  const measuredRow = register.facilities.find((row) => row.id === measured.id);
  const unmeasuredRow = register.facilities.find((row) => row.id === unmeasured.id);

  assert.equal(measuredRow?.areaHectares, 1.25);
  assert.equal(unmeasuredRow?.areaHectares, null);
  assert.equal(unmeasuredRow?.areaHectares === 0, false, "unknown must not be serialised as 0");
  assert.equal(register.summary.areaKnownHectares, 3.75);
  assert.equal(register.summary.areaUnknownCount, 1);
});

test("a capacity is only accepted with a unit, and a rejected write leaves nothing behind", async () => {
  const before = await prisma.location.count({ where: { divisionId: divisionA } });

  await rejected(
    facilities.createFacility(manager, divisionA, { name: "Bag store", facilityType: "STORE", nominalCapacity: 400 }),
    400,
    /unit/i
  );
  await rejected(
    facilities.createFacility(manager, divisionA, { name: "Ghost store", capacityUnit: "bags" }),
    400,
    /capacity/i
  );

  assert.equal(await prisma.location.count({ where: { divisionId: divisionA } }), before);
  assert.equal(await prisma.location.count({ where: { name: "Bag store" } }), 0);

  const stored = await facilities.createFacility(manager, divisionA, {
    name: "Bag store",
    facilityType: "STORE",
    nominalCapacity: 400,
    capacityUnit: "bags"
  });
  assert.equal(stored.nominalCapacity, 400);
  assert.equal(stored.capacityUnit, "bags");
});

test("a parent facility must share the division and the hierarchy cannot loop", async () => {
  const parent = await facilities.createFacility(manager, divisionA, { name: "Shed block", facilityType: "SHED" });
  const child = await facilities.createFacility(manager, divisionA, {
    name: "Shed 1",
    facilityType: "SHED",
    parentId: parent.id
  });
  assert.equal(child.parentId, parent.id);

  const foreign = await facilities.createFacility(admin, divisionB, { name: "Pond row", facilityType: "POND" });
  await rejected(
    facilities.createFacility(manager, divisionA, { name: "Cross-division child", parentId: foreign.id }),
    400,
    /same division/i
  );
  await rejected(facilities.updateFacility(admin, parent.id, { parentId: child.id }), 400, /loop/i);
  await rejected(facilities.updateFacility(admin, parent.id, { parentId: parent.id }), 400, /its own parent/i);

  const detail = await facilities.facilityDetail(admin, parent.id);
  assert.deepEqual(
    detail.children.map((row) => row.id),
    [child.id]
  );
});

test("retiring a facility that is still in service is refused until it is emptied", async () => {
  const hatchery = await facilities.createFacility(manager, divisionA, {
    name: "Hatchery",
    facilityType: "SHED"
  });
  const unit = await prisma.aquacultureUnit.create({
    data: { divisionId: divisionA, locationId: hatchery.id, name: "Hatchery trough", type: "TANK" }
  });

  await rejected(
    facilities.updateFacility(manager, hatchery.id, { status: "DECOMMISSIONED" }),
    409,
    /still in use/i
  );
  assert.equal((await prisma.location.findUnique({ where: { id: hatchery.id } }))?.status, "OPERATIONAL");

  await prisma.aquacultureUnit.update({ where: { id: unit.id }, data: { isActive: false } });

  const retired = await facilities.updateFacility(manager, hatchery.id, { status: "DECOMMISSIONED" });
  assert.equal(retired.status, "DECOMMISSIONED");
  assert.deepEqual(await auditActionsFor(hatchery.id), ["facility.create", "facility.update"]);
});

test("maintenance is pending until management decides it, and a decision is final", async () => {
  const store = await facilities.createFacility(manager, divisionA, { name: "Feed store", facilityType: "STORE" });

  const record = await facilities.recordFacilityMaintenance(manager, store.id, {
    kind: "REPAIR",
    performedAt: "2026-12-20",
    summary: "Replaced the leaking roof sheet",
    sourceRef: "field note 12"
  });
  assert.equal(record.verification, "PENDING");
  assert.equal(record.recordedById, manager.id);
  assert.equal(record.decidedById, null);

  const queue = await facilities.listMaintenanceQueue(admin);
  assert.equal(queue.filter((row) => row.facilityId === store.id && row.verification === "PENDING").length, 1);

  // The operations role that recorded the work cannot confirm it.
  await rejected(
    facilities.decideFacilityMaintenance(manager, store.id, record.id, {
      verification: "VERIFIED",
      evidenceRef: "invoice 88"
    }),
    403
  );
  // Evidence is mandatory, even for management.
  await rejected(
    facilities.decideFacilityMaintenance(admin, store.id, record.id, { verification: "VERIFIED", evidenceRef: "" }),
    400
  );

  const decided = await facilities.decideFacilityMaintenance(executive, store.id, record.id, {
    verification: "VERIFIED",
    evidenceRef: "invoice 88"
  });
  assert.equal(decided.verification, "VERIFIED");
  assert.equal(decided.decidedById, executive.id);
  assert.ok(decided.decidedAt instanceof Date);

  // A decided record is history: it cannot be re-decided in either direction.
  await rejected(
    facilities.decideFacilityMaintenance(admin, store.id, record.id, {
      verification: "DISPUTED",
      evidenceRef: "later memory"
    }),
    409,
    /already been decided/i
  );

  const disputedStore = await facilities.createFacility(manager, divisionA, { name: "Old store" });
  const second = await facilities.recordFacilityMaintenance(manager, disputedStore.id, {
    kind: "INSPECTION",
    performedAt: "2026-12-21",
    summary: "Walls reported cracked"
  });
  const disputed = await facilities.decideFacilityMaintenance(admin, disputedStore.id, second.id, {
    verification: "DISPUTED",
    evidenceRef: "photo 12"
  });
  assert.equal(disputed.verification, "DISPUTED");
  assert.deepEqual(await auditActionsFor(record.id), [
    "facility.maintenance.record",
    "facility.maintenance.decide"
  ]);
});

test("a division manager cannot reach another division's facilities", async () => {
  const foreign = await facilities.createFacility(admin, divisionB, { name: "Out-of-scope pond", facilityType: "POND" });

  await rejected(facilities.listFacilityRegister(manager, divisionB), 403);
  await rejected(facilities.facilityDetail(manager, foreign.id), 403);
  await rejected(facilities.createFacility(manager, divisionB, { name: "Unauthorised pond" }), 403);
  await rejected(facilities.updateFacility(manager, foreign.id, { status: "UNDER_MAINTENANCE" }), 403);
  await rejected(
    facilities.recordFacilityMaintenance(manager, foreign.id, {
      kind: "INSPECTION",
      performedAt: "2026-12-22",
      summary: "Peered over the fence"
    }),
    403
  );

  const ownRegister = await facilities.listFacilityRegister(manager);
  assert.ok(ownRegister.facilities.length > 0);
  assert.equal(
    ownRegister.facilities.some((row) => row.divisionId === divisionB),
    false,
    "the unfiltered register must stay inside the actor's divisions"
  );
});

test("a failed audit insert rolls the facility write back", async () => {
  await prisma.$executeRawUnsafe(
    `CREATE OR REPLACE FUNCTION ${FAILURE_FUNCTION}() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated facility audit failure'; END; $$ LANGUAGE plpgsql;`
  );
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${FAILURE_TRIGGER} ON "AuditEvent";`);
  await prisma.$executeRawUnsafe(
    `CREATE TRIGGER ${FAILURE_TRIGGER} BEFORE INSERT ON "AuditEvent" FOR EACH ROW EXECUTE FUNCTION ${FAILURE_FUNCTION}();`
  );

  try {
    await assert.rejects(
      facilities.createFacility(admin, divisionA, { name: "Audit-failure kennel", facilityType: "KENNEL" })
    );
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${FAILURE_TRIGGER} ON "AuditEvent";`);
    await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${FAILURE_FUNCTION}();`);
  }

  assert.equal(await prisma.location.count({ where: { name: "Audit-failure kennel" } }), 0);
});
