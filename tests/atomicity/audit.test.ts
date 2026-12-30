import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prisma } from "../../src/lib/db";
import * as finance from "../../src/lib/services/finance";
import * as reports from "../../src/lib/services/reports";
import * as assets from "../../src/lib/services/assets";
import * as feed from "../../src/lib/services/feed";
import * as sales from "../../src/lib/services/sales";
import * as aquaculture from "../../src/lib/services/aquaculture";
import { getMedia } from "../../src/lib/services/media";
import type { Actor } from "../../src/lib/permissions";

const FAILURE_FUNCTION = "rhema_test_fail_audit_fn";
const FAILURE_TRIGGER = "rhema_test_fail_audit_trg";

let admin: Actor;
let manager: Actor;
let marketing: Actor;
let divisionOne: string;
let divisionTwo: string;
let divisionThree: string;
let ingredientId: string;
let customerId: string;
let animalId: string;
let unitOne: string;
let cycleOne: string;
let cohortOne: string;
let unitTwo: string;
let cycleTwo: string;
let cohortTwo: string;
let unitThree: string;
let cycleThree: string;
let cohortThree: string;
let mediaRoot: string;

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);

function pngFile(name = "evidence.png"): File {
  return new File([PNG], name, { type: "image/png" });
}

async function makeCohort(divisionId: string, quantity: number) {
  const tag = crypto.randomUUID().slice(0, 8);
  const unit = await prisma.aquacultureUnit.create({
    data: { divisionId, name: `Unit ${tag}`, type: "POND" }
  });
  const cycle = await prisma.aquacultureCycle.create({
    data: { unitId: unit.id, name: `Cycle ${tag}`, startedAt: new Date("2026-01-01T00:00:00.000Z") }
  });
  const cohort = await prisma.fishCohort.create({
    data: { cycleId: cycle.id, label: `Cohort ${tag}`, quantity, currentQuantity: quantity }
  });
  return { unitId: unit.id, cycleId: cycle.id, cohortId: cohort.id };
}

async function installAuditFailure() {
  await prisma.$executeRawUnsafe(
    `CREATE OR REPLACE FUNCTION ${FAILURE_FUNCTION}() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated audit failure'; END; $$ LANGUAGE plpgsql;`
  );
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${FAILURE_TRIGGER} ON "AuditEvent";`);
  await prisma.$executeRawUnsafe(
    `CREATE TRIGGER ${FAILURE_TRIGGER} BEFORE INSERT ON "AuditEvent" FOR EACH ROW EXECUTE FUNCTION ${FAILURE_FUNCTION}();`
  );
}

async function removeAuditFailure() {
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${FAILURE_TRIGGER} ON "AuditEvent";`);
  await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${FAILURE_FUNCTION}();`);
}

before(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for the atomicity tests.");
  execFileSync("npx", ["prisma", "migrate", "reset", "--force", "--skip-generate", "--skip-seed"], {
    env: process.env,
    stdio: "pipe"
  });

  const org = await prisma.organisation.create({ data: { name: "Atomic Test Farm", currency: "NGN" } });
  const one = await prisma.division.create({ data: { orgId: org.id, name: "Division One", code: "D1" } });
  const two = await prisma.division.create({ data: { orgId: org.id, name: "Division Two", code: "D2" } });
  const three = await prisma.division.create({ data: { orgId: org.id, name: "Division Three", code: "D3" } });
  divisionOne = one.id;
  divisionTwo = two.id;
  divisionThree = three.id;

  mediaRoot = mkdtempSync(join(tmpdir(), "rhema-atomic-media-"));
  process.env.MEDIA_ROOT = mediaRoot;

  const adminUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Atomic Admin",
      email: "atomic-admin@test.local",
      passwordHash: "not-used-in-tests",
      role: "ADMIN",
      canAccessRecipes: true,
      canAccessFinance: true
    }
  });
  const managerUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Atomic Manager",
      email: "atomic-manager@test.local",
      passwordHash: "not-used-in-tests",
      role: "OPERATIONS_MANAGER",
      divisionAccess: {
        create: [
          { divisionId: divisionOne, level: "WRITE" },
          { divisionId: divisionTwo, level: "WRITE" }
        ]
      }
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

  const ingredient = await prisma.ingredient.create({ data: { name: "Atomic maize", unit: "kg" } });
  ingredientId = ingredient.id;
  await prisma.stockMovement.create({
    data: {
      kind: "INGREDIENT_IN",
      ingredientId,
      divisionId: divisionTwo,
      quantity: 100,
      unit: "kg",
      recordedById: managerUser.id
    }
  });

  const customer = await prisma.customer.create({
    data: { orgId: org.id, name: "Atomic Buyer", createdById: managerUser.id }
  });
  customerId = customer.id;

  const animal = await prisma.animal.create({
    data: { divisionId: divisionOne, species: "RABBIT", tag: "AT-1", status: "AVAILABLE", createdById: managerUser.id }
  });
  animalId = animal.id;

  const marketingUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Atomic Marketing",
      email: "atomic-marketing@test.local",
      passwordHash: "not-used-in-tests",
      role: "MARKETING",
      divisionAccess: { create: [{ divisionId: divisionThree, level: "READ" }] }
    }
  });
  marketing = {
    id: marketingUser.id,
    orgId: marketingUser.orgId,
    name: marketingUser.name,
    role: "MARKETING",
    canAccessRecipes: false,
    canAccessFinance: false
  };

  async function seedAquaculture(divisionId: string, name: string, quantity: number) {
    const unit = await prisma.aquacultureUnit.create({
      data: { divisionId, name: `${name} Pond`, type: "POND" }
    });
    const cycle = await prisma.aquacultureCycle.create({
      data: { unitId: unit.id, name: `${name} Cycle`, startedAt: new Date("2026-01-01T00:00:00.000Z") }
    });
    const cohort = await prisma.fishCohort.create({
      data: { cycleId: cycle.id, label: `${name} Cohort`, quantity, currentQuantity: quantity }
    });
    return { unitId: unit.id, cycleId: cycle.id, cohortId: cohort.id };
  }

  const oneScope = await seedAquaculture(divisionOne, "One", 1000);
  unitOne = oneScope.unitId;
  cycleOne = oneScope.cycleId;
  cohortOne = oneScope.cohortId;
  const twoScope = await seedAquaculture(divisionTwo, "Two", 500);
  unitTwo = twoScope.unitId;
  cycleTwo = twoScope.cycleId;
  cohortTwo = twoScope.cohortId;
  const threeScope = await seedAquaculture(divisionThree, "Three", 500);
  unitThree = threeScope.unitId;
  cycleThree = threeScope.cycleId;
  cohortThree = threeScope.cohortId;
});

after(async () => {
  await removeAuditFailure().catch(() => undefined);
  await prisma.$disconnect();
  if (mediaRoot) rmSync(mediaRoot, { recursive: true, force: true });
});

test("a successful business write commits its audit event", async () => {
  const transaction = await finance.createTransaction(admin, {
    type: "EXPENSE",
    amount: 250,
    occurredAt: "2026-03-01",
    description: "Atomic success",
    divisionId: divisionOne
  });
  const audit = await prisma.auditEvent.findFirst({
    where: { entityType: "Transaction", entityId: transaction.id }
  });
  assert.ok(audit, "the audit event must exist for a committed transaction");
  assert.equal(audit?.action, "finance.transaction.create");
});

test("audit failure rolls back a finance transaction and a retry leaves no duplicates", async () => {
  const description = "Atomic rollback finance";
  const accountsBefore = await prisma.financialAccount.count();
  await installAuditFailure();
  await assert.rejects(() =>
    finance.createTransaction(admin, {
      type: "EXPENSE",
      amount: 500,
      occurredAt: "2026-03-02",
      description,
      divisionId: divisionOne
    })
  );
  assert.equal(await prisma.transaction.count({ where: { description } }), 0, "the transaction must roll back");
  assert.equal(
    await prisma.financialAccount.count(),
    accountsBefore,
    "side effects roll back too"
  );
  await removeAuditFailure();

  const retried = await finance.createTransaction(admin, {
    type: "EXPENSE",
    amount: 500,
    occurredAt: "2026-03-02",
    description,
    divisionId: divisionOne
  });
  assert.equal(await prisma.transaction.count({ where: { description } }), 1);
  assert.equal(await prisma.auditEvent.count({ where: { entityType: "Transaction", entityId: retried.id } }), 1);
});

test("audit failure rolls back a daily report", async () => {
  const marker = "Atomic report rollback";
  await installAuditFailure();
  await assert.rejects(() => reports.createDailyReport(manager, { divisionId: divisionOne, workCompleted: marker }));
  assert.equal(await prisma.dailyReport.count({ where: { workCompleted: marker } }), 0);
  await removeAuditFailure();

  const report = await reports.createDailyReport(manager, { divisionId: divisionOne, workCompleted: marker });
  assert.equal(await prisma.dailyReport.count({ where: { workCompleted: marker } }), 1);
  assert.equal(await prisma.auditEvent.count({ where: { entityType: "DailyReport", entityId: report.id } }), 1);
});

test("audit failure rolls back an asset", async () => {
  const marker = "Atomic asset rollback";
  await installAuditFailure();
  await assert.rejects(() => assets.createAsset(admin, { name: marker, category: "Equipment" }));
  assert.equal(await prisma.asset.count({ where: { name: marker } }), 0);
  await removeAuditFailure();
});

test("audit failure rolls back a feed batch and its stock movements", async () => {
  const before = await prisma.stockMovement.count();
  await installAuditFailure();
  await assert.rejects(() =>
    feed.createBatch(manager, { divisionId: divisionTwo, items: [{ ingredientId, quantity: 5 }] })
  );
  assert.equal(await prisma.productionBatch.count(), 0, "the batch must roll back");
  assert.equal(await prisma.batchIngredient.count(), 0, "batch lines must roll back");
  assert.equal(await prisma.stockMovement.count(), before, "consumption must roll back");
  await removeAuditFailure();
});

test("audit failure rolls back an order and its animal reservation", async () => {
  await installAuditFailure();
  await assert.rejects(() =>
    sales.createOrder(manager, {
      customerId,
      divisionId: divisionOne,
      status: "RESERVATION",
      items: [{ animalId, quantity: 1, unitPrice: 15000 }]
    })
  );
  assert.equal(await prisma.order.count(), 0, "the order must roll back");
  assert.equal((await prisma.animal.findUniqueOrThrow({ where: { id: animalId } })).status, "AVAILABLE");
  await removeAuditFailure();

  const order = await sales.createOrder(manager, {
    customerId,
    divisionId: divisionOne,
    status: "RESERVATION",
    items: [{ animalId, quantity: 1, unitPrice: 15000 }]
  });
  assert.equal(await prisma.order.count(), 1);
  assert.equal((await prisma.animal.findUniqueOrThrow({ where: { id: animalId } })).status, "RESERVED");
  assert.equal(await prisma.auditEvent.count({ where: { entityType: "Order", entityId: order.id } }), 1);
});


// --- Aquaculture cohort operations ----------------------------------------

test("verified recounts increase and decrease stock with a server-computed difference", async () => {
  const scope = await makeCohort(divisionOne, 100);

  const up = await aquaculture.recordCohortRecount(manager, {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    resultingQuantity: 140,
    method: "VERIFIED_COUNT",
    recountedAt: "2026-04-01T08:00:00.000Z",
    difference: 9999
  });
  assert.equal(up.previousQuantity, 100);
  assert.equal(up.resultingQuantity, 140);
  assert.equal(up.difference, 40, "the difference must be computed on the server");

  let cohort = await prisma.fishCohort.findUniqueOrThrow({ where: { id: scope.cohortId } });
  assert.equal(cohort.currentQuantity, 140);
  assert.equal(cohort.quantity, 100, "the original stocked quantity must never change");

  const down = await aquaculture.recordCohortRecount(manager, {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    resultingQuantity: 90,
    method: "VERIFIED_COUNT",
    recountedAt: "2026-04-02T08:00:00.000Z"
  });
  assert.equal(down.previousQuantity, 140);
  assert.equal(down.difference, -50);

  cohort = await prisma.fishCohort.findUniqueOrThrow({ where: { id: scope.cohortId } });
  assert.equal(cohort.currentQuantity, 90);
  assert.equal(cohort.quantity, 100);
});

test("an estimate stays an estimate and a later verified count preserves it", async () => {
  const scope = await makeCohort(divisionOne, 200);

  const estimate = await aquaculture.recordCohortRecount(manager, {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    resultingQuantity: 180,
    method: "ESTIMATED_COUNT",
    methodDetails: "Visual estimate from the bank",
    recountedAt: "2026-04-03T08:00:00.000Z"
  });
  assert.equal(estimate.method, "ESTIMATED_COUNT");

  const verified = await aquaculture.recordCohortRecount(manager, {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    resultingQuantity: 175,
    method: "VERIFIED_COUNT",
    recountedAt: "2026-04-04T08:00:00.000Z"
  });
  assert.equal(verified.method, "VERIFIED_COUNT");

  const rows = await prisma.aquacultureCohortRecount.findMany({
    where: { cohortId: scope.cohortId },
    orderBy: { createdAt: "asc" }
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].method, "ESTIMATED_COUNT");
  assert.equal(rows[0].resultingQuantity, 180);
  assert.equal(rows[1].method, "VERIFIED_COUNT");
  assert.equal(rows[1].previousQuantity, 180);
});

test("invalid recount quantities are rejected", async () => {
  const scope = await makeCohort(divisionOne, 50);
  const base = {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    method: "VERIFIED_COUNT" as const,
    recountedAt: "2026-04-05T08:00:00.000Z"
  };
  await assert.rejects(
    () => aquaculture.recordCohortRecount(manager, { ...base, resultingQuantity: -1 }),
    /greater than or equal to 0/
  );
  await assert.rejects(
    () => aquaculture.recordCohortRecount(manager, { ...base, resultingQuantity: 1.5 }),
    /integer/i
  );
  assert.equal(await prisma.aquacultureCohortRecount.count({ where: { cohortId: scope.cohortId } }), 0);
});

test("a duplicate idempotency key does not duplicate a recount", async () => {
  const scope = await makeCohort(divisionOne, 300);
  const key = crypto.randomUUID();
  const input = {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    resultingQuantity: 320,
    method: "VERIFIED_COUNT" as const,
    recountedAt: "2026-04-06T08:00:00.000Z",
    idempotencyKey: key
  };
  const first = await aquaculture.recordCohortRecount(manager, input);
  const second = await aquaculture.recordCohortRecount(manager, input);
  assert.equal(second.id, first.id);
  assert.equal(await prisma.aquacultureCohortRecount.count({ where: { cohortId: scope.cohortId } }), 1);
  assert.equal((await prisma.fishCohort.findUniqueOrThrow({ where: { id: scope.cohortId } })).currentQuantity, 320);
});

test("a stale expected previous quantity is rejected", async () => {
  const scope = await makeCohort(divisionOne, 100);
  await assert.rejects(
    () =>
      aquaculture.recordCohortRecount(manager, {
        unitId: scope.unitId,
        cycleId: scope.cycleId,
        cohortId: scope.cohortId,
        resultingQuantity: 120,
        method: "VERIFIED_COUNT",
        recountedAt: "2026-04-07T08:00:00.000Z",
        expectedPreviousQuantity: 99
      }),
    (error: unknown) => (error as { status?: number }).status === 409
  );
  assert.equal((await prisma.fishCohort.findUniqueOrThrow({ where: { id: scope.cohortId } })).currentQuantity, 100);
  assert.equal(await prisma.aquacultureCohortRecount.count({ where: { cohortId: scope.cohortId } }), 0);
});

test("concurrent recounts cannot silently overwrite one another", async () => {
  const scope = await makeCohort(divisionOne, 100);
  const base = {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    method: "VERIFIED_COUNT" as const,
    recountedAt: "2026-04-08T08:00:00.000Z",
    expectedPreviousQuantity: 100
  };
  const results = await Promise.allSettled([
    aquaculture.recordCohortRecount(manager, { ...base, resultingQuantity: 120 }),
    aquaculture.recordCohortRecount(manager, { ...base, resultingQuantity: 130 })
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);

  const cohort = await prisma.fishCohort.findUniqueOrThrow({ where: { id: scope.cohortId } });
  assert.ok([120, 130].includes(cohort.currentQuantity));
  assert.equal(await prisma.aquacultureCohortRecount.count({ where: { cohortId: scope.cohortId } }), 1);
});

test("recounts are rejected across divisions and without ops:write", async () => {
  const foreign = await makeCohort(divisionThree, 100);
  await assert.rejects(
    () =>
      aquaculture.recordCohortRecount(manager, {
        unitId: foreign.unitId,
        cycleId: foreign.cycleId,
        cohortId: foreign.cohortId,
        resultingQuantity: 90,
        method: "VERIFIED_COUNT",
        recountedAt: "2026-04-09T08:00:00.000Z"
      }),
    (error: unknown) => (error as { status?: number }).status === 403
  );

  const own = await makeCohort(divisionOne, 100);
  await assert.rejects(
    () =>
      aquaculture.recordCohortRecount(marketing, {
        unitId: own.unitId,
        cycleId: own.cycleId,
        cohortId: own.cohortId,
        resultingQuantity: 90,
        method: "VERIFIED_COUNT",
        recountedAt: "2026-04-09T08:00:00.000Z"
      }),
    (error: unknown) => (error as { status?: number }).status === 403
  );
});

test("an audit failure leaves neither a stock update nor a recount ledger entry", async () => {
  const scope = await makeCohort(divisionOne, 100);
  await installAuditFailure();
  await assert.rejects(() =>
    aquaculture.recordCohortRecount(manager, {
      unitId: scope.unitId,
      cycleId: scope.cycleId,
      cohortId: scope.cohortId,
      resultingQuantity: 150,
      method: "VERIFIED_COUNT",
      recountedAt: "2026-04-10T08:00:00.000Z"
    })
  );
  await removeAuditFailure();
  assert.equal((await prisma.fishCohort.findUniqueOrThrow({ where: { id: scope.cohortId } })).currentQuantity, 100);
  assert.equal(await prisma.aquacultureCohortRecount.count({ where: { cohortId: scope.cohortId } }), 0);
});

test("a zero-mortality inspection is saved without touching stock or mortality", async () => {
  const scope = await makeCohort(divisionOne, 100);
  const inspection = await aquaculture.recordInspection(manager, {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    inspectedAt: "2026-05-01T07:00:00.000Z",
    mortalityCount: 0,
    notes: "All fish active, no dead fish seen"
  });
  assert.equal(inspection.mortalityCount, 0);
  assert.equal(inspection.mortalities.length, 0);
  assert.equal((await prisma.fishCohort.findUniqueOrThrow({ where: { id: scope.cohortId } })).currentQuantity, 100);
  assert.equal(await prisma.mortalityRecord.count({ where: { cohortId: scope.cohortId } }), 0);
});

test("a positive inspection creates a linked mortality record and reduces stock", async () => {
  const scope = await makeCohort(divisionOne, 100);
  const inspection = await aquaculture.recordInspection(manager, {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    inspectedAt: "2026-05-02T07:00:00.000Z",
    mortalityCount: 15
  });
  assert.equal(inspection.mortalityCount, 15);
  assert.equal(inspection.mortalities.length, 1);
  assert.equal(inspection.mortalities[0].inspectionId, inspection.id);
  assert.equal((await prisma.fishCohort.findUniqueOrThrow({ where: { id: scope.cohortId } })).currentQuantity, 85);
});

test("mortality greater than recorded stock is rejected without partial records", async () => {
  const scope = await makeCohort(divisionOne, 10);
  await assert.rejects(
    () =>
      aquaculture.recordInspection(manager, {
        unitId: scope.unitId,
        cycleId: scope.cycleId,
        cohortId: scope.cohortId,
        inspectedAt: "2026-05-03T07:00:00.000Z",
        mortalityCount: 11
      }),
    (error: unknown) => (error as { status?: number }).status === 400
  );
  assert.equal(await prisma.aquacultureInspection.count({ where: { cohortId: scope.cohortId } }), 0);
  assert.equal(await prisma.mortalityRecord.count({ where: { cohortId: scope.cohortId } }), 0);
  assert.equal((await prisma.fishCohort.findUniqueOrThrow({ where: { id: scope.cohortId } })).currentQuantity, 10);
});

test("a missing mortality count is rejected", async () => {
  const scope = await makeCohort(divisionOne, 10);
  await assert.rejects(() =>
    aquaculture.recordInspection(manager, {
      unitId: scope.unitId,
      inspectedAt: "2026-05-04T07:00:00.000Z"
    } as never)
  );
  assert.equal(await prisma.aquacultureInspection.count({ where: { cohortId: scope.cohortId } }), 0);
});

test("a unit-level inspection without a cohort is recorded without inventing one", async () => {
  const scope = await makeCohort(divisionOne, 10);
  const inspection = await aquaculture.recordInspection(manager, {
    unitId: scope.unitId,
    inspectedAt: "2026-05-05T07:00:00.000Z",
    mortalityCount: 0
  });
  assert.equal(inspection.cohortId, null);
  assert.equal(inspection.cycleId, null);
});

test("an inspection with a cohort from another unit is rejected", async () => {
  const a = await makeCohort(divisionOne, 10);
  const b = await makeCohort(divisionOne, 10);
  await assert.rejects(
    () =>
      aquaculture.recordInspection(manager, {
        unitId: a.unitId,
        cycleId: a.cycleId,
        cohortId: b.cohortId,
        inspectedAt: "2026-05-06T07:00:00.000Z",
        mortalityCount: 0
      }),
    (error: unknown) => (error as { status?: number }).status === 400
  );
});

test("a duplicate inspection idempotency key does not duplicate stock changes", async () => {
  const scope = await makeCohort(divisionOne, 100);
  const key = crypto.randomUUID();
  const input = {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    inspectedAt: "2026-05-07T07:00:00.000Z",
    mortalityCount: 5,
    idempotencyKey: key
  };
  const first = await aquaculture.recordInspection(manager, input);
  const second = await aquaculture.recordInspection(manager, input);
  assert.equal(second.id, first.id);
  assert.equal(await prisma.aquacultureInspection.count({ where: { cohortId: scope.cohortId } }), 1);
  assert.equal(await prisma.mortalityRecord.count({ where: { cohortId: scope.cohortId } }), 1);
  assert.equal((await prisma.fishCohort.findUniqueOrThrow({ where: { id: scope.cohortId } })).currentQuantity, 95);
});

test("an audit failure rolls back an inspection, its mortality record and the stock change", async () => {
  const scope = await makeCohort(divisionOne, 100);
  await installAuditFailure();
  await assert.rejects(() =>
    aquaculture.recordInspection(manager, {
      unitId: scope.unitId,
      cycleId: scope.cycleId,
      cohortId: scope.cohortId,
      inspectedAt: "2026-05-08T07:00:00.000Z",
      mortalityCount: 20
    })
  );
  await removeAuditFailure();
  assert.equal(await prisma.aquacultureInspection.count({ where: { cohortId: scope.cohortId } }), 0);
  assert.equal(await prisma.mortalityRecord.count({ where: { cohortId: scope.cohortId } }), 0);
  assert.equal((await prisma.fishCohort.findUniqueOrThrow({ where: { id: scope.cohortId } })).currentQuantity, 100);
});

test("feeding events enforce status rules and remain separate records", async () => {
  const scope = await makeCohort(divisionOne, 100);
  const base = {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    feedType: "Grower pellets",
    quantityUnit: "kg"
  };
  const morning = await aquaculture.recordFeedingEvent(manager, {
    ...base,
    fedAt: "2026-06-01T07:00:00.000Z",
    quantity: 2.5,
    status: "FED"
  });
  const evening = await aquaculture.recordFeedingEvent(manager, {
    ...base,
    fedAt: "2026-06-01T17:00:00.000Z",
    quantity: 3,
    status: "PARTIAL",
    reason: "Fish stopped feeding"
  });
  assert.notEqual(morning.id, evening.id);
  assert.equal(await prisma.aquacultureFeedingEvent.count({ where: { cohortId: scope.cohortId } }), 2);
  assert.equal(Number(morning.quantity), 2.5);
  assert.equal(morning.quantityUnit, "kg");
  const totals = aquaculture.summariseFeedingByDay([morning, evening]);
  assert.equal(totals[0].quantity, 5.5);
});

test("a not-fed event requires zero quantity and a reason", async () => {
  const scope = await makeCohort(divisionOne, 100);
  const base = {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    fedAt: "2026-06-02T07:00:00.000Z",
    feedType: "Grower pellets",
    quantityUnit: "kg"
  };
  const notFed = await aquaculture.recordFeedingEvent(manager, { ...base, quantity: 0, status: "NOT_FED", reason: "Pump failed" });
  assert.equal(Number(notFed.quantity), 0);

  await assert.rejects(
    () => aquaculture.recordFeedingEvent(manager, { ...base, quantity: 0, status: "NOT_FED" }),
    (error: unknown) => (error as { status?: number }).status === 400
  );
  await assert.rejects(
    () => aquaculture.recordFeedingEvent(manager, { ...base, quantity: 1, status: "NOT_FED", reason: "Pump failed" }),
    (error: unknown) => (error as { status?: number }).status === 400
  );
  await assert.rejects(
    () => aquaculture.recordFeedingEvent(manager, { ...base, quantity: 0, status: "FED" }),
    (error: unknown) => (error as { status?: number }).status === 400
  );
});

test("feeding rejects invalid cohort relationships and unauthorized actors", async () => {
  const a = await makeCohort(divisionOne, 10);
  const b = await makeCohort(divisionOne, 10);
  const input = {
    unitId: a.unitId,
    cycleId: a.cycleId,
    cohortId: b.cohortId,
    fedAt: "2026-06-03T07:00:00.000Z",
    feedType: "Pellets",
    quantity: 1,
    quantityUnit: "kg",
    status: "FED" as const
  };
  await assert.rejects(
    () => aquaculture.recordFeedingEvent(manager, input),
    (error: unknown) => (error as { status?: number }).status === 400
  );
  await assert.rejects(
    () => aquaculture.recordFeedingEvent(marketing, { ...input, cohortId: a.cohortId }),
    (error: unknown) => (error as { status?: number }).status === 403
  );
});

test("a treatment records explicit units and keeps unknown values unknown", async () => {
  const scope = await makeCohort(divisionOne, 100);
  const treatment = await aquaculture.recordTreatment(manager, {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    name: "Oxytetracycline bath",
    activeIngredient: "Oxytetracycline",
    doseAmount: 10,
    doseUnit: "g",
    concentration: 50,
    concentrationUnit: "mg/L",
    applicationMethod: "Bath",
    startedAt: "2026-07-01T09:00:00.000Z",
    endedAt: "2026-07-01T11:00:00.000Z",
    withdrawalDays: 21,
    reason: "Bacterial infection"
  });
  assert.equal(Number(treatment.doseAmount), 10);
  assert.equal(treatment.doseUnit, "g");
  assert.equal(Number(treatment.concentration), 50);
  assert.equal(treatment.concentrationUnit, "mg/L");
  assert.equal(treatment.withdrawalDays, 21);

  const sparse = await aquaculture.recordTreatment(manager, {
    unitId: scope.unitId,
    name: "Salt dip",
    startedAt: "2026-07-02T09:00:00.000Z",
    reason: "Routine handling"
  });
  assert.equal(sparse.activeIngredient, null);
  assert.equal(sparse.doseAmount, null);
  assert.equal(sparse.doseUnit, null);
  assert.equal(sparse.concentration, null);
  assert.equal(sparse.withdrawalDays, null);
  assert.equal(sparse.withdrawalUntil, null);
});

test("treatment rejects invalid dose units, date ranges and cross-unit incidents", async () => {
  const scope = await makeCohort(divisionOne, 100);
  const base = { unitId: scope.unitId, name: "Treatment", reason: "Reason" };

  await assert.rejects(
    () => aquaculture.recordTreatment(manager, { ...base, doseAmount: 5, startedAt: "2026-07-03T09:00:00.000Z" }),
    (error: unknown) => (error as { status?: number }).status === 400
  );
  await assert.rejects(
    () =>
      aquaculture.recordTreatment(manager, {
        ...base,
        startedAt: "2026-07-04T09:00:00.000Z",
        endedAt: "2026-07-03T09:00:00.000Z"
      }),
    (error: unknown) => (error as { status?: number }).status === 400
  );

  const other = await makeCohort(divisionTwo, 100);
  const incident = await aquaculture.createIncident(manager, {
    unitId: other.unitId,
    type: "DISEASE",
    startedAt: "2026-07-03T09:00:00.000Z",
    description: "Outbreak"
  });
  await assert.rejects(
    () =>
      aquaculture.recordTreatment(manager, {
        ...base,
        incidentId: incident.id,
        startedAt: "2026-07-03T09:00:00.000Z"
      }),
    (error: unknown) => (error as { status?: number }).status === 400
  );

  await assert.rejects(
    () => aquaculture.recordTreatment(marketing, { ...base, startedAt: "2026-07-03T09:00:00.000Z" }),
    (error: unknown) => (error as { status?: number }).status === 403
  );
});

test("a treatment can be linked to an incident in the same context", async () => {
  const scope = await makeCohort(divisionOne, 100);
  const incident = await aquaculture.createIncident(manager, {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    type: "DISEASE",
    startedAt: "2026-07-05T09:00:00.000Z",
    description: "Lesions on the flank"
  });
  const treatment = await aquaculture.recordTreatment(manager, {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    incidentId: incident.id,
    name: "Dose",
    startedAt: "2026-07-05T10:00:00.000Z",
    reason: "Treat lesions"
  });
  assert.equal(treatment.incidentId, incident.id);
});

test("incidents support an optional cohort and reject mismatched relationships", async () => {
  const scope = await makeCohort(divisionOne, 100);
  const unitLevel = await aquaculture.createIncident(manager, {
    unitId: scope.unitId,
    type: "POWER_OUTAGE",
    startedAt: "2026-08-01T09:00:00.000Z",
    description: "Mains power failed"
  });
  assert.equal(unitLevel.cohortId, null);

  const linked = await aquaculture.createIncident(manager, {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    type: "DISEASE",
    startedAt: "2026-08-02T09:00:00.000Z",
    description: "Sick fish"
  });
  assert.equal(linked.cohortId, scope.cohortId);
  assert.equal(linked.cycleId, scope.cycleId);

  const other = await makeCohort(divisionOne, 100);
  await assert.rejects(
    () =>
      aquaculture.createIncident(manager, {
        unitId: scope.unitId,
        cycleId: scope.cycleId,
        cohortId: other.cohortId,
        type: "DISEASE",
        startedAt: "2026-08-03T09:00:00.000Z",
        description: "Mismatch"
      }),
    (error: unknown) => (error as { status?: number }).status === 400
  );
});

test("evidence is authorized, retained after resolution and protected across divisions", async () => {
  const scope = await makeCohort(divisionOne, 100);
  const incident = await aquaculture.createIncident(manager, {
    unitId: scope.unitId,
    type: "EQUIPMENT",
    startedAt: "2026-08-04T09:00:00.000Z",
    description: "Aerator failed"
  });

  const withEvidence = await aquaculture.recordIncidentEvidence(manager, incident.id, pngFile());
  assert.equal(withEvidence.evidence.length, 1);
  const mediaId = withEvidence.evidence[0].id;

  const resolved = await aquaculture.updateIncident(manager, incident.id, {
    status: "RESOLVED",
    resolutionNotes: "Aerator replaced"
  });
  assert.equal(resolved.status, "RESOLVED");
  const afterResolve = await aquaculture.getIncident(manager, incident.id);
  assert.equal(afterResolve.evidence.length, 1, "evidence must survive resolution");

  const { buffer } = await getMedia(manager, mediaId);
  assert.ok(buffer.length > 0);

  await assert.rejects(
    () => getMedia(marketing, mediaId),
    (error: unknown) => (error as { status?: number }).status === 403
  );
  await assert.rejects(
    () => aquaculture.recordIncidentEvidence(marketing, incident.id, pngFile()),
    (error: unknown) => (error as { status?: number }).status === 403
  );
});

test("a failed evidence upload leaves no orphan media or association", async () => {
  const scope = await makeCohort(divisionOne, 100);
  const incident = await aquaculture.createIncident(manager, {
    unitId: scope.unitId,
    type: "WATER_QUALITY",
    startedAt: "2026-08-05T09:00:00.000Z",
    description: "Algae bloom"
  });
  const before = await prisma.media.count();

  await assert.rejects(
    () => aquaculture.recordIncidentEvidence(manager, "missing-incident-id", pngFile()),
    (error: unknown) => (error as { status?: number }).status === 404
  );
  assert.equal(await prisma.media.count(), before, "a missing incident must not stage an upload");

  await installAuditFailure();
  await assert.rejects(() => aquaculture.recordIncidentEvidence(manager, incident.id, pngFile()));
  await removeAuditFailure();
  assert.equal(await prisma.media.count(), before, "no orphan media after a failed upload");
  const fresh = await aquaculture.getIncident(manager, incident.id);
  assert.equal(fresh.evidence.length, 0);
});

test("observation boolean flags and cohort linkage persist through the service", async () => {
  const scope = await makeCohort(divisionOne, 100);
  const observation = await aquaculture.recordObservation(manager, {
    unitId: scope.unitId,
    cycleId: scope.cycleId,
    cohortId: scope.cohortId,
    kind: "PUMP_CHECK",
    observedAt: "2026-09-01T07:00:00.000Z",
    pumpRunning: false,
    powerAvailable: true
  });
  assert.equal(observation.cohortId, scope.cohortId);
  assert.equal(observation.pumpRunning, false, "an explicit no must be stored, not dropped");
  assert.equal(observation.powerAvailable, true);
});
