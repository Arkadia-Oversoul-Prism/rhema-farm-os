import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { prisma } from "../../src/lib/db";
import * as finance from "../../src/lib/services/finance";
import * as reports from "../../src/lib/services/reports";
import * as assets from "../../src/lib/services/assets";
import * as feed from "../../src/lib/services/feed";
import * as sales from "../../src/lib/services/sales";
import type { Actor } from "../../src/lib/permissions";

const FAILURE_FUNCTION = "rhema_test_fail_audit_fn";
const FAILURE_TRIGGER = "rhema_test_fail_audit_trg";

let admin: Actor;
let manager: Actor;
let divisionOne: string;
let divisionTwo: string;
let ingredientId: string;
let customerId: string;
let animalId: string;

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
  divisionOne = one.id;
  divisionTwo = two.id;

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

  admin = { id: adminUser.id, name: adminUser.name, role: "ADMIN", canAccessRecipes: true, canAccessFinance: true };
  manager = {
    id: managerUser.id,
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

  const customer = await prisma.customer.create({ data: { name: "Atomic Buyer", createdById: managerUser.id } });
  customerId = customer.id;

  const animal = await prisma.animal.create({
    data: { divisionId: divisionOne, species: "RABBIT", tag: "AT-1", status: "AVAILABLE", createdById: managerUser.id }
  });
  animalId = animal.id;
});

after(async () => {
  await removeAuditFailure().catch(() => undefined);
  await prisma.$disconnect();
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
