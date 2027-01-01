import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { ZodError } from "zod";
import { prisma } from "../../src/lib/db";
import { ApiError } from "../../src/lib/errors";
import * as harvests from "../../src/lib/services/harvests";
import type { Actor } from "../../src/lib/permissions";

let admin: Actor;
let manager: Actor;
let marketing: Actor;
let executive: Actor;
let outsider: Actor;
let divisionA: string;
let divisionB: string;
let locationA: string;
let locationB: string;
let cycleA: string;
let cycleB: string;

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

  const org = await prisma.organisation.create({ data: { name: "Harvest Test Farm", currency: "NGN" } });
  const otherOrg = await prisma.organisation.create({ data: { name: "Neighbouring Farm", currency: "NGN" } });
  const a = await prisma.division.create({ data: { orgId: org.id, name: "Livestock", code: "LIV" } });
  const b = await prisma.division.create({ data: { orgId: org.id, name: "Aquaculture", code: "AQU" } });
  const foreign = await prisma.division.create({ data: { orgId: otherOrg.id, name: "Foreign", code: "FOR" } });
  divisionA = a.id;
  divisionB = b.id;

  const adminUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Harvest Admin",
      email: "harvest-admin@test.local",
      passwordHash: "not-used-in-tests",
      role: "ADMIN"
    }
  });
  const managerUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Harvest Manager",
      email: "harvest-manager@test.local",
      passwordHash: "not-used-in-tests",
      role: "OPERATIONS_MANAGER",
      divisionAccess: { create: [{ divisionId: divisionA, level: "WRITE" }] }
    }
  });
  const marketingUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Harvest Marketing",
      email: "harvest-marketing@test.local",
      passwordHash: "not-used-in-tests",
      role: "MARKETING",
      divisionAccess: { create: [{ divisionId: divisionA, level: "WRITE" }] }
    }
  });
  const executiveUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Harvest Executive",
      email: "harvest-executive@test.local",
      passwordHash: "not-used-in-tests",
      role: "EXECUTIVE"
    }
  });
  const outsiderUser = await prisma.user.create({
    data: {
      orgId: otherOrg.id,
      name: "Harvest Outsider",
      email: "harvest-outsider@test.local",
      passwordHash: "not-used-in-tests",
      role: "ADMIN",
      divisionAccess: { create: [{ divisionId: foreign.id, level: "WRITE" }] }
    }
  });

  admin = { id: adminUser.id, orgId: adminUser.orgId, name: adminUser.name, role: "ADMIN", canAccessRecipes: true, canAccessFinance: true };
  manager = { id: managerUser.id, orgId: managerUser.orgId, name: managerUser.name, role: "OPERATIONS_MANAGER", canAccessRecipes: false, canAccessFinance: false };
  marketing = { id: marketingUser.id, orgId: marketingUser.orgId, name: marketingUser.name, role: "MARKETING", canAccessRecipes: false, canAccessFinance: false };
  executive = { id: executiveUser.id, orgId: executiveUser.orgId, name: executiveUser.name, role: "EXECUTIVE", canAccessRecipes: false, canAccessFinance: false };
  outsider = { id: outsiderUser.id, orgId: outsiderUser.orgId, name: outsiderUser.name, role: "ADMIN", canAccessRecipes: true, canAccessFinance: true };

  locationA = (await prisma.location.create({ data: { divisionId: divisionA, name: "Rabbitry A" } })).id;
  locationB = (await prisma.location.create({ data: { divisionId: divisionB, name: "Pond B" } })).id;

  const unitA = await prisma.aquacultureUnit.create({
    data: { divisionId: divisionA, name: "Pond 1", type: "POND" }
  });
  const unitB = await prisma.aquacultureUnit.create({
    data: { divisionId: divisionB, name: "Pond 2", type: "POND" }
  });
  cycleA = (
    await prisma.aquacultureCycle.create({
      data: { unitId: unitA.id, name: "Cycle A", startedAt: new Date("2026-01-05T00:00:00.000Z") }
    })
  ).id;
  cycleB = (
    await prisma.aquacultureCycle.create({
      data: { unitId: unitB.id, name: "Cycle B", startedAt: new Date("2026-01-05T00:00:00.000Z") }
    })
  ).id;
});

after(async () => {
  await prisma.$disconnect();
});

test("records a primary harvest with its measurement and audits the write", async () => {
  const harvest = await harvests.createHarvest(manager, {
    divisionId: divisionA,
    product: "Rabbit",
    harvestedAt: "2026-11-20T07:30:00.000Z",
    quantity: 12.5,
    quantityUnit: "kg",
    provenance: "PRIMARY",
    locationId: locationA
  });

  assert.equal(harvest.provenance, "PRIMARY");
  assert.equal(harvest.quantity, 12.5);
  assert.equal(harvest.quantityUnit, "kg");
  assert.equal(harvest.quantityStatus, "MEASURED");
  assert.equal(harvest.verification, "PENDING", "a record is never born confirmed");
  assert.deepEqual(await auditActionsFor(harvest.id), ["harvest.create"]);
});

test("an unmeasured harvest is stored as unknown and reported as unknown, never as zero", async () => {
  const measured = await harvests.createHarvest(manager, {
    divisionId: divisionA,
    product: "Rabbit",
    harvestedAt: "2026-11-21T07:30:00.000Z",
    quantity: 3,
    quantityUnit: "kg",
    provenance: "PRIMARY"
  });
  const unmeasured = await harvests.createHarvest(manager, {
    divisionId: divisionA,
    product: "Rabbit",
    harvestedAt: "2026-11-22T07:30:00.000Z",
    provenance: "PRIMARY"
  });

  assert.equal(unmeasured.quantity, null);
  assert.equal(unmeasured.quantityUnit, null);
  assert.equal(unmeasured.quantityStatus, "UNKNOWN");
  assert.notEqual(unmeasured.quantity, 0, "unknown must never be serialised as 0");

  const listed = await harvests.listHarvests(manager, { divisionId: divisionA });
  assert.ok(listed.summary.quantityUnknownCount >= 1);
  assert.equal(listed.harvests.find((row) => row.id === unmeasured.id)?.quantity, null);
  assert.equal(listed.harvests.find((row) => row.id === measured.id)?.quantity, 3);
});

test("a rejected harvest leaves nothing behind", async () => {
  const before = await prisma.harvestRecord.count();

  await rejected(
    harvests.createHarvest(manager, {
      divisionId: divisionA,
      product: "Rabbit",
      harvestedAt: "2026-11-23T07:30:00.000Z",
      quantity: 4,
      provenance: "PRIMARY"
    }),
    400,
    /unit/i
  );
  await rejected(
    harvests.createHarvest(manager, {
      divisionId: divisionA,
      product: "Rabbit",
      harvestedAt: "2026-11-23T07:30:00.000Z",
      quantity: 4,
      quantityUnit: "kg",
      quantityStatus: "UNKNOWN",
      provenance: "PRIMARY"
    }),
    400,
    /UNKNOWN/
  );
  await rejected(
    harvests.createHarvest(manager, {
      divisionId: divisionA,
      product: "Rabbit",
      harvestedAt: "2999-01-01T00:00:00.000Z",
      quantity: 4,
      quantityUnit: "kg",
      provenance: "PRIMARY"
    }),
    400,
    /future/
  );

  assert.equal(await prisma.harvestRecord.count(), before);
});

test("a reconstruction must name its source, and stays unconfirmed even when it does", async () => {
  await rejected(
    harvests.createHarvest(manager, {
      divisionId: divisionA,
      product: "Catfish",
      harvestedAt: "2025-09-01T00:00:00.000Z",
      quantity: 400,
      quantityUnit: "kg",
      provenance: "RECONSTRUCTED"
    }),
    400,
    /name the record/i
  );

  const reconstructed = await harvests.createHarvest(manager, {
    divisionId: divisionA,
    product: "Catfish",
    harvestedAt: "2025-09-01T00:00:00.000Z",
    quantity: 400,
    quantityUnit: "kg",
    provenance: "RECONSTRUCTED",
    sourceRef: "RECON_09_harvests_and_sales.csv#row-12"
  });

  assert.equal(reconstructed.provenance, "RECONSTRUCTED");
  assert.equal(reconstructed.verification, "PENDING");

  // A confirmed primary harvest, so the confirmed figure is non-trivial and the
  // reconstruction has something it could wrongly be added to.
  const primary = await harvests.createHarvest(manager, {
    divisionId: divisionA,
    product: "Rabbit",
    harvestedAt: "2025-09-02T00:00:00.000Z",
    quantity: 7,
    quantityUnit: "kg",
    provenance: "PRIMARY"
  });
  await harvests.decideHarvest(manager, primary.id, { decision: "VERIFIED", evidenceRef: "weigh-sheet-2025-09-02" });

  const listed = await harvests.listHarvests(manager, { divisionId: divisionA });
  assert.equal(
    listed.summary.confirmedByUnit.kg,
    7,
    "a reconstruction is recorded but never enters the confirmed production figure"
  );
  assert.ok(listed.summary.recordedByUnit.kg >= 407, "the reconstruction is still in the ledger figure");
});

test("a harvest cannot borrow another division's location or cycle", async () => {
  await rejected(
    harvests.createHarvest(manager, {
      divisionId: divisionA,
      product: "Rabbit",
      harvestedAt: "2026-11-24T07:30:00.000Z",
      quantity: 1,
      quantityUnit: "kg",
      provenance: "PRIMARY",
      locationId: locationB
    }),
    400,
    /own division/
  );
  await rejected(
    harvests.createHarvest(admin, {
      divisionId: divisionA,
      product: "Catfish",
      harvestedAt: "2026-11-24T07:30:00.000Z",
      quantity: 1,
      quantityUnit: "kg",
      provenance: "PRIMARY",
      cycleId: cycleB
    }),
    400,
    /own division/
  );

  const own = await harvests.createHarvest(manager, {
    divisionId: divisionA,
    product: "Catfish",
    harvestedAt: "2026-11-24T07:30:00.000Z",
    quantity: 2,
    quantityUnit: "kg",
    provenance: "PRIMARY",
    cycleId: cycleA
  });
  assert.equal(own.cycle?.id, cycleA);
});

test("only operations authority may record or decide a harvest", async () => {
  await rejected(
    harvests.createHarvest(marketing, {
      divisionId: divisionA,
      product: "Rabbit",
      harvestedAt: "2026-11-25T07:30:00.000Z",
      quantity: 1,
      quantityUnit: "kg",
      provenance: "PRIMARY"
    }),
    403,
    /operations roles/
  );
  await rejected(
    harvests.createHarvest(executive, {
      divisionId: divisionA,
      product: "Rabbit",
      harvestedAt: "2026-11-25T07:30:00.000Z",
      quantity: 1,
      quantityUnit: "kg",
      provenance: "PRIMARY"
    }),
    403
  );

  // A manager with WRITE on one division cannot write into another.
  await rejected(
    harvests.createHarvest(manager, {
      divisionId: divisionB,
      product: "Catfish",
      harvestedAt: "2026-11-25T07:30:00.000Z",
      quantity: 1,
      quantityUnit: "kg",
      provenance: "PRIMARY"
    }),
    403,
    /division/i
  );

  const existing = await prisma.harvestRecord.findFirstOrThrow({ where: { divisionId: divisionA } });
  await rejected(
    harvests.decideHarvest(marketing, existing.id, { decision: "VERIFIED", evidenceRef: "tally-sheet-1" }),
    403
  );
});

test("another organisation cannot read, decide or list this farm's harvests", async () => {
  const harvest = await prisma.harvestRecord.findFirstOrThrow({ where: { divisionId: divisionA } });

  await rejected(harvests.harvestDetail(outsider, harvest.id), 404, /not found/i);
  await rejected(
    harvests.decideHarvest(outsider, harvest.id, { decision: "VERIFIED", evidenceRef: "forged" }),
    404,
    /not found/i
  );
  await rejected(
    harvests.createHarvest(outsider, {
      divisionId: divisionA,
      product: "Rabbit",
      harvestedAt: "2026-11-27T07:30:00.000Z",
      quantity: 1,
      quantityUnit: "kg",
      provenance: "PRIMARY"
    }),
    404,
    /Division not found/
  );

  const listed = await harvests.listHarvests(outsider, {});
  assert.equal(listed.harvests.length, 0, "a foreign organisation sees an empty register, not this farm's rows");
});

test("a human decision confirms a harvest once, is audited, and can be disputed", async () => {
  const harvest = await harvests.createHarvest(manager, {
    divisionId: divisionA,
    product: "Rabbit",
    harvestedAt: "2026-11-26T07:30:00.000Z",
    quantity: 6,
    quantityUnit: "kg",
    provenance: "PRIMARY"
  });
  assert.equal(harvest.verification, "PENDING");

  const confirmed = await harvests.decideHarvest(manager, harvest.id, {
    decision: "VERIFIED",
    evidenceRef: "weigh-sheet-2026-11-26"
  });
  assert.equal(confirmed.verification, "VERIFIED");
  assert.ok(confirmed.decidedAt);

  await rejected(
    harvests.decideHarvest(manager, harvest.id, { decision: "VERIFIED", evidenceRef: "weigh-sheet-2026-11-26" }),
    409,
    /already confirmed/
  );

  const disputed = await harvests.decideHarvest(admin, harvest.id, {
    decision: "DISPUTED",
    evidenceRef: "scale-calibration-report"
  });
  assert.equal(disputed.verification, "DISPUTED");
  assert.deepEqual(await auditActionsFor(harvest.id), ["harvest.create", "harvest.verify", "harvest.dispute"]);
});

test("a decision requires a decision and a named evidence reference", async () => {
  const harvest = await prisma.harvestRecord.findFirstOrThrow({ where: { divisionId: divisionA } });

  await rejected(harvests.decideHarvest(admin, harvest.id, { decision: "VERIFIED" }), 400);
  await rejected(harvests.decideHarvest(admin, harvest.id, { decision: "VERIFIED", evidenceRef: "no" }), 400);
  await rejected(harvests.decideHarvest(admin, harvest.id, { decision: "MAYBE", evidenceRef: "a-ref" }), 400);
  await rejected(harvests.decideHarvest(admin, "does-not-exist", { decision: "VERIFIED", evidenceRef: "a-ref" }), 404);
});
