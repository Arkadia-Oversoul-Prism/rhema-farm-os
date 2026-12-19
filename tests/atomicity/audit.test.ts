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
import { commitPendingOperation } from "../../src/lib/services/ai";
import { previewHash } from "../../src/lib/ai/tokens";
import { ENTITIES } from "../../src/lib/ai/entities";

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

  admin = { id: adminUser.id, name: adminUser.name, role: "ADMIN", canAccessRecipes: true, canAccessFinance: true, orgId: org.id };
  manager = {
    id: managerUser.id,
    name: managerUser.name,
    role: "OPERATIONS_MANAGER",
    canAccessRecipes: false,
    canAccessFinance: false,
    orgId: org.id
  };

  const ingredient = await prisma.ingredient.create({ data: { orgId: org.id, name: "Atomic maize", unit: "kg" } });
  ingredientId = ingredient.id;
  await prisma.stockMovement.create({
    data: {
      orgId: org.id,
      kind: "INGREDIENT_IN",
      ingredientId,
      divisionId: divisionTwo,
      quantity: 100,
      unit: "kg",
      recordedById: managerUser.id
    }
  });

  const customer = await prisma.customer.create({ data: { orgId: org.id, name: "Atomic Buyer", createdById: managerUser.id } });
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


test("audit failure rolls back an AI commit and leaves the confirmation usable", async () => {
  const client = await prisma.aiClient.create({
    data: { id: "atomic-ai-client", name: "Atomic Claude", redirectUris: ["https://atomic.test/cb"] }
  });
  const grant = await prisma.aiOAuthGrant.create({
    data: {
      userId: manager.id,
      clientId: client.id,
      orgId: manager.orgId!,
      scopes: ["ai:data:read", "ai:data:write"]
    }
  });
  await prisma.aiAuthorization.create({
    data: {
      userId: manager.id,
      orgId: manager.orgId!,
      scopes: ["ai:data:read", "ai:data:write"],
      grantedById: admin.id
    }
  });

  const tag = "ATOMIC-AI-1";
  const operations = [{ entity: "animal", action: "create" as const, values: { divisionId: divisionOne, species: "RABBIT", tag } }];
  const rows = [
    { index: 0, entity: "animal", action: "create", status: "CREATE" as const, values: operations[0].values }
  ];
  const summary = { total: 1, create: 1, update: 0, skip: 0, error: 0 };
  const hash = previewHash({ operations, rows, summary });
  const operation = await prisma.aiPendingOperation.create({
    data: {
      orgId: manager.orgId!,
      userId: manager.id,
      clientId: client.id,
      grantId: grant.id,
      kind: "bulk",
      summary: "Atomic AI commit",
      payload: { operations },
      preview: { rows, summary },
      previewHash: hash,
      requestId: "atomic-ai-request",
      expiresAt: new Date(Date.now() + 600_000),
      status: "CONFIRMED",
      confirmedAt: new Date(),
      confirmedById: manager.id,
      confirmationExpiresAt: new Date(Date.now() + 600_000)
    }
  });

  await installAuditFailure();
  await assert.rejects(() =>
    commitPendingOperation(operation.id, {
      actor: manager,
      orgId: manager.orgId!,
      clientId: client.id,
      grantId: grant.id,
      requestId: "atomic-ai-commit",
      source: "ai:atomic-claude",
      previewHash: hash
    })
  );
  assert.equal(await prisma.animal.count({ where: { tag } }), 0, "the animal must roll back");
  assert.equal(
    (await prisma.aiPendingOperation.findUniqueOrThrow({ where: { id: operation.id } })).status,
    "CONFIRMED",
    "the one-time confirmation must survive a failed commit"
  );
  await removeAuditFailure();

  const committed = await commitPendingOperation(operation.id, {
    actor: manager,
    orgId: manager.orgId!,
    clientId: client.id,
    grantId: grant.id,
    requestId: "atomic-ai-commit",
    source: "ai:atomic-claude",
    previewHash: hash
  });
  assert.equal(committed.replayed, false);
  assert.equal(await prisma.animal.count({ where: { tag } }), 1);
  const event = await prisma.auditEvent.findFirst({ where: { action: "ai.operation.commit", entityId: operation.id } });
  assert.ok(event, "the commit audit event must exist");
  assert.equal(event?.actorId, manager.id);

  const replay = await commitPendingOperation(operation.id, {
    actor: manager,
    orgId: manager.orgId!,
    clientId: client.id,
    grantId: grant.id,
    requestId: "atomic-ai-replay",
    source: "ai:atomic-claude"
  });
  assert.equal(replay.replayed, true);
  assert.equal(await prisma.animal.count({ where: { tag } }), 1, "a replay must not create a second animal");
});

test("P2-A: organisation-wide ingredient retrieval matches list visibility", async () => {
  const org = await prisma.organisation.findFirstOrThrow();
  const restricted = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Restricted Division Manager",
      email: "restricted-division@test.local",
      passwordHash: "not-used-in-tests",
      role: "OPERATIONS_MANAGER",
      divisionAccess: { create: { divisionId: divisionOne, level: "READ" } }
    }
  });
  const actor: Actor = {
    id: restricted.id,
    name: restricted.name,
    role: "OPERATIONS_MANAGER",
    canAccessRecipes: false,
    canAccessFinance: false,
    orgId: org.id
  };
  const organisationWide = await prisma.ingredient.create({
    data: { orgId: org.id, name: "Organisation-wide ingredient", unit: "kg" }
  });
  await prisma.stockMovement.create({
    data: {
      orgId: org.id,
      kind: "INGREDIENT_IN",
      ingredientId: organisationWide.id,
      divisionId: null,
      finishedGoodId: null,
      quantity: 5,
      unit: "kg",
      recordedById: restricted.id
    }
  });
  const foreign = await prisma.ingredient.create({
    data: { orgId: org.id, name: "Foreign division ingredient", unit: "kg" }
  });
  await prisma.stockMovement.create({
    data: {
      orgId: org.id,
      kind: "INGREDIENT_IN",
      ingredientId: foreign.id,
      divisionId: divisionTwo,
      quantity: 5,
      unit: "kg",
      recordedById: restricted.id
    }
  });

  const allowed = await ENTITIES.ingredient.get!(actor, organisationWide.id);
  assert.equal((allowed as { id: string }).id, organisationWide.id);
  await assert.rejects(() => ENTITIES.ingredient.get!(actor, foreign.id), /access to this ingredient/);
});

test("cross-division transaction order is rejected before mutation", async () => {
  const order = await prisma.order.create({
    data: {
      orderNumber: "ATOMIC-CROSS-DIVISION-ORDER",
      customerId,
      divisionId: divisionOne,
      createdById: manager.id
    }
  });
  const description = "Cross-division order transaction";
  await assert.rejects(
    () =>
      finance.createTransaction(admin, {
        type: "INCOME",
        amount: 100,
        occurredAt: "2026-03-03",
        description,
        divisionId: divisionTwo,
        orderId: order.id
      }),
    /order belongs to another division/
  );
  assert.equal(await prisma.transaction.count({ where: { description } }), 0);
});
