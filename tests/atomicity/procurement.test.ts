import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { ZodError } from "zod";
import { prisma } from "../../src/lib/db";
import { ApiError } from "../../src/lib/errors";
import * as procurement from "../../src/lib/services/procurement";
import * as inventory from "../../src/lib/services/inventory";
import type { Actor } from "../../src/lib/permissions";

let admin: Actor;
let manager: Actor;
let marketing: Actor;
let outsider: Actor;
let divisionA: string;
let divisionB: string;
let supplierOne: string;
let supplierTwo: string;
let itemId: string;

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

  const org = await prisma.organisation.create({ data: { name: "Procurement Test Farm", currency: "NGN" } });
  const otherOrg = await prisma.organisation.create({ data: { name: "Neighbouring Farm", currency: "GHS" } });
  const a = await prisma.division.create({ data: { orgId: org.id, name: "Feed Mill", code: "FED" } });
  const b = await prisma.division.create({ data: { orgId: org.id, name: "Rabbitry", code: "RAB" } });
  const foreign = await prisma.division.create({ data: { orgId: otherOrg.id, name: "Foreign", code: "FOR" } });
  divisionA = a.id;
  divisionB = b.id;

  const adminUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Procurement Admin",
      email: "procurement-admin@test.local",
      passwordHash: "not-used-in-tests",
      role: "ADMIN"
    }
  });
  const managerUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Procurement Manager",
      email: "procurement-manager@test.local",
      passwordHash: "not-used-in-tests",
      role: "OPERATIONS_MANAGER",
      divisionAccess: { create: [{ divisionId: divisionA, level: "WRITE" }] }
    }
  });
  const marketingUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Procurement Marketing",
      email: "procurement-marketing@test.local",
      passwordHash: "not-used-in-tests",
      role: "MARKETING"
    }
  });
  const outsiderUser = await prisma.user.create({
    data: {
      orgId: otherOrg.id,
      name: "Procurement Outsider",
      email: "procurement-outsider@test.local",
      passwordHash: "not-used-in-tests",
      role: "ADMIN",
      divisionAccess: { create: [{ divisionId: foreign.id, level: "WRITE" }] }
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
  marketing = {
    id: marketingUser.id,
    orgId: marketingUser.orgId,
    name: marketingUser.name,
    role: "MARKETING",
    canAccessRecipes: false,
    canAccessFinance: false
  };
  outsider = {
    id: outsiderUser.id,
    orgId: outsiderUser.orgId,
    name: outsiderUser.name,
    role: "ADMIN",
    canAccessRecipes: true,
    canAccessFinance: true
  };

  const one = await prisma.supplier.create({ data: { name: "Delta Diesel Ltd", contactName: "Ada" } });
  const two = await prisma.supplier.create({ data: { name: "Sahel Packaging" } });
  supplierOne = one.id;
  supplierTwo = two.id;

  const item = await inventory.createInventoryItem(admin, {
    divisionId: divisionA,
    name: "Diesel",
    unit: "L",
    reorderLevel: 200
  });
  itemId = item.id;
});

after(async () => {
  await prisma.$disconnect();
});

async function engage(overrides: Record<string, unknown> = {}) {
  return procurement.createEngagement(admin, {
    divisionId: divisionA,
    supplierId: supplierOne,
    accountRef: "ACC-1",
    paymentTermsDays: 30,
    ...overrides
  });
}

function orderInput(overrides: Record<string, unknown> = {}) {
  return {
    divisionId: divisionA,
    engagementId: engagementId,
    reference: `PO-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    lines: [{ inventoryItemId: itemId, description: "Diesel", quantity: 100, unit: "L", unitPrice: 1.5 }],
    ...overrides
  };
}

let engagementId: string;

async function approvedOrder(quantity = 100) {
  const created = await procurement.createPurchaseOrder(admin, orderInput({
    lines: [{ inventoryItemId: itemId, description: "Diesel", quantity, unit: "L", unitPrice: 1.5 }]
  }));
  await procurement.submitPurchaseOrder(admin, created.id);
  await procurement.decidePurchaseOrder(manager, created.id, { decision: "APPROVE" });
  return created;
}

test("an engagement binds a supplier to one division and is audited", async () => {
  const engagement = await engage();
  engagementId = engagement.id;
  assert.equal(engagement.divisionId, divisionA);
  assert.equal(engagement.supplier.name, "Delta Diesel Ltd");
  assert.equal(engagement.isActive, true);
  assert.equal(engagement.paymentTermsDays, 30);
  assert.deepEqual(await auditActionsFor(engagement.id), ["procurement.engagement.create"]);
});

test("the same supplier cannot be engaged twice in one division", async () => {
  await rejected(engage(), 409, /already trades/);
});

test("an engagement for another organisation's division is concealed as absent", async () => {
  await rejected(
    procurement.createEngagement(outsider, { divisionId: divisionA, supplierId: supplierTwo }),
    404,
    /Division not found/
  );
});

test("an order is denominated in the organisation's currency, not the caller's", async () => {
  const order = await procurement.createPurchaseOrder(admin, orderInput());
  assert.equal(order.currency, "NGN");
  assert.equal(order.status, "PLANNED");
  assert.equal(order.requestedById, admin.id);
  assert.equal(order.progress.orderedValue, 150);
  assert.equal(order.lines[0].orderedQuantity, 100);
  assert.equal(order.lines[0].receivedQuantity, 0);
  // A receipt that never happened is not a zero-quantity receipt.
  assert.equal(order.progress.fullyReceived, false);
});

test("a client cannot choose the currency or the status", async () => {
  await rejected(procurement.createPurchaseOrder(admin, { ...orderInput(), currency: "USD" }), 400);
  await rejected(procurement.createPurchaseOrder(admin, { ...orderInput(), status: "APPROVED" }), 400);
});

test("an order reference is unique within its division", async () => {
  const reference = "PO-FIXED-1";
  await procurement.createPurchaseOrder(admin, orderInput({ reference }));
  await rejected(procurement.createPurchaseOrder(admin, orderInput({ reference })), 409, /already uses that reference/);
});

test("a suspended supplier cannot take a new order", async () => {
  const engagement = await procurement.createEngagement(admin, {
    divisionId: divisionB,
    supplierId: supplierTwo
  });
  await procurement.decideEngagement(admin, engagement.id, { decision: "SUSPEND", reason: "Late deliveries." });
  await rejected(
    procurement.createPurchaseOrder(admin, orderInput({ divisionId: divisionB, engagementId: engagement.id })),
    409,
    /suspended/
  );
});

test("a line ordered in a unit the item is not held in is refused", async () => {
  await rejected(
    procurement.createPurchaseOrder(
      admin,
      orderInput({
        lines: [{ inventoryItemId: itemId, description: "Diesel", quantity: 10, unit: "kg", unitPrice: 1.5 }]
      })
    ),
    400,
    /held in L/
  );
});

test("a quantity that cannot be stored exactly is refused, not rounded", async () => {
  await rejected(
    procurement.createPurchaseOrder(
      admin,
      orderInput({
        lines: [{ inventoryItemId: itemId, description: "Diesel", quantity: 0.0004, unit: "L", unitPrice: 1.5 }]
      })
    ),
    400,
    /cannot be recorded without rounding/
  );
});

test("submission moves a planned order to pending and is audited", async () => {
  const created = await procurement.createPurchaseOrder(admin, orderInput());
  const submitted = await procurement.submitPurchaseOrder(manager, created.id);
  assert.equal(submitted.status, "PENDING");
  assert.ok(submitted.submittedAt);
  assert.deepEqual(await auditActionsFor(created.id), [
    "procurement.order.create",
    "procurement.order.submit"
  ]);

  // An order awaiting a decision cannot be submitted a second time.
  await rejected(procurement.submitPurchaseOrder(manager, created.id), 400, /cannot be submitted/);
});

test("the person who raised an order cannot approve it", async () => {
  const created = await procurement.createPurchaseOrder(manager, orderInput());
  await procurement.submitPurchaseOrder(manager, created.id);
  await rejected(
    procurement.decidePurchaseOrder(manager, created.id, { decision: "APPROVE" }),
    400,
    /cannot approve or reject it/
  );
  const approved = await procurement.decidePurchaseOrder(admin, created.id, { decision: "APPROVE" });
  assert.equal(approved.status, "APPROVED");
});

test("a rejection must record a reason and leaves the order rejected", async () => {
  const created = await procurement.createPurchaseOrder(admin, orderInput());
  await procurement.submitPurchaseOrder(admin, created.id);
  await rejected(procurement.decidePurchaseOrder(manager, created.id, { decision: "REJECT" }), 400, /must record the reason/);

  const rejectedOrder = await procurement.decidePurchaseOrder(manager, created.id, {
    decision: "REJECT",
    reason: "Rate above the agreed contract."
  });
  assert.equal(rejectedOrder.status, "REJECTED");
  assert.equal(rejectedOrder.decisionReason, "Rate above the agreed contract.");
  assert.deepEqual(await auditActionsFor(created.id), [
    "procurement.order.create",
    "procurement.order.submit",
    "procurement.order.reject"
  ]);

  // A rejected order is not a licence to buy: nothing can be received against it.
  await rejected(
    procurement.receivePurchaseOrder(admin, created.id, { lines: [{ lineId: created.lines[0].id, quantity: 1 }] }),
    400,
    /cannot be received against/
  );
});

test("receiving an approved order puts stock in the item's ledger and names the order", async () => {
  const created = await approvedOrder(100);
  const lineId = created.lines[0].id;

  const result = await procurement.receivePurchaseOrder(admin, created.id, {
    receivedAt: "2026-12-20T09:00:00.000Z",
    lines: [{ lineId, quantity: 60 }]
  });

  assert.equal(result.order.lines[0].receivedQuantity, 60);
  assert.equal(result.order.lines[0].remainingQuantity, 40);
  // A partly delivered order is still approved; partiality is derived, not a status.
  assert.equal(result.order.status, "APPROVED");
  assert.equal(result.order.progress.partiallyReceived, true);

  const stock = await inventory.inventoryDetail(admin, itemId);
  assert.ok(stock.stock.balance >= 60, `expected the receipt to reach stock, saw ${stock.stock.balance}`);

  const movement = await prisma.inventoryMovement.findFirst({
    where: { purchaseOrderLineId: lineId },
    select: { kind: true, quantity: true, provenance: true, sourceRef: true, unit: true }
  });
  assert.ok(movement);
  assert.equal(movement.kind, "RECEIPT");
  assert.equal(movement.provenance, "PRIMARY");
  assert.equal(movement.sourceRef, created.reference);
  assert.equal(movement.unit, "L");
});

test("over-receipt is refused and writes no movement", async () => {
  const created = await approvedOrder(10);
  const lineId = created.lines[0].id;
  await procurement.receivePurchaseOrder(admin, created.id, { lines: [{ lineId, quantity: 6 }] });

  const before = await prisma.inventoryMovement.count({ where: { purchaseOrderLineId: lineId } });
  await rejected(
    procurement.receivePurchaseOrder(admin, created.id, { lines: [{ lineId, quantity: 5 }] }),
    400,
    /Only 4 is still outstanding/
  );
  const after = await prisma.inventoryMovement.count({ where: { purchaseOrderLineId: lineId } });
  assert.equal(after, before);
});

test("a fully received order becomes completed", async () => {
  const created = await approvedOrder(8);
  const lineId = created.lines[0].id;
  await procurement.receivePurchaseOrder(admin, created.id, { lines: [{ lineId, quantity: 5 }] });
  const result = await procurement.receivePurchaseOrder(admin, created.id, { lines: [{ lineId, quantity: 3 }] });

  assert.equal(result.order.status, "COMPLETED");
  assert.equal(result.order.progress.fullyReceived, true);
  assert.equal(result.order.lines[0].remainingQuantity, 0);
  assert.deepEqual(await auditActionsFor(created.id), [
    "procurement.order.create",
    "procurement.order.submit",
    "procurement.order.approve",
    "procurement.order.receive",
    "procurement.order.receive"
  ]);
});

test("stock that has arrived stops the order being abandoned", async () => {
  const created = await approvedOrder(5);
  const lineId = created.lines[0].id;
  await procurement.receivePurchaseOrder(admin, created.id, { lines: [{ lineId, quantity: 1 }] });

  await rejected(
    procurement.abortPurchaseOrder(admin, created.id, { reason: "No longer needed." }),
    409,
    /already arrived/
  );
});

test("abandoning an unreceived order keeps the row and is audited", async () => {
  const created = await procurement.createPurchaseOrder(admin, orderInput());
  const aborted = await procurement.abortPurchaseOrder(admin, created.id, { reason: "Quote withdrawn." });

  assert.equal(aborted.status, "ABORTED");
  assert.equal(aborted.decisionReason, "Quote withdrawn.");
  const stillThere = await prisma.purchaseOrder.findUnique({ where: { id: created.id } });
  assert.ok(stillThere, "an abandoned order is a status, not a deletion");
  assert.deepEqual(await auditActionsFor(created.id), ["procurement.order.create", "procurement.order.abort"]);
});

test("a marketing user cannot commit the farm to a purchase", async () => {
  await rejected(procurement.createPurchaseOrder(marketing, orderInput()), 403, /Only operations roles/);
});

test("another organisation's administrator cannot read the order", async () => {
  const created = await procurement.createPurchaseOrder(admin, orderInput());
  await rejected(procurement.purchaseOrderDetail(outsider, created.id), 404);
  await rejected(procurement.abortPurchaseOrder(outsider, created.id, { reason: "Not mine." }), 404);
});

test("the order list reports what is outstanding without inventing a value for it", async () => {
  const listed = await procurement.listPurchaseOrders(admin, { divisionId: divisionA });
  assert.ok(listed.orders.length > 0);
  assert.equal(listed.summary.withoutLinesCount, 0);
  for (const order of listed.orders) {
    assert.equal(typeof order.progress.orderedValue, "number");
    assert.equal(order.progress.orderedValue !== null, true);
  }
});
