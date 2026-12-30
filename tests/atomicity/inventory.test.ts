import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { ZodError } from "zod";
import { prisma } from "../../src/lib/db";
import { ApiError } from "../../src/lib/errors";
import * as inventory from "../../src/lib/services/inventory";
import type { Actor } from "../../src/lib/permissions";

let admin: Actor;
let manager: Actor;
let marketing: Actor;
let executive: Actor;
let outsider: Actor;
let divisionA: string;
let divisionB: string;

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

  const org = await prisma.organisation.create({ data: { name: "Inventory Test Farm", currency: "NGN" } });
  const otherOrg = await prisma.organisation.create({ data: { name: "Neighbouring Farm", currency: "NGN" } });
  const a = await prisma.division.create({ data: { orgId: org.id, name: "Feed Mill", code: "FED" } });
  const b = await prisma.division.create({ data: { orgId: org.id, name: "Rabbitry", code: "RAB" } });
  const foreign = await prisma.division.create({ data: { orgId: otherOrg.id, name: "Foreign", code: "FOR" } });
  divisionA = a.id;
  divisionB = b.id;

  const adminUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Inventory Admin",
      email: "inventory-admin@test.local",
      passwordHash: "not-used-in-tests",
      role: "ADMIN"
    }
  });
  const managerUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Inventory Manager",
      email: "inventory-manager@test.local",
      passwordHash: "not-used-in-tests",
      role: "OPERATIONS_MANAGER",
      divisionAccess: { create: [{ divisionId: divisionA, level: "WRITE" }] }
    }
  });
  const marketingUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Inventory Marketing",
      email: "inventory-marketing@test.local",
      passwordHash: "not-used-in-tests",
      role: "MARKETING"
    }
  });
  const executiveUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Inventory Executive",
      email: "inventory-executive@test.local",
      passwordHash: "not-used-in-tests",
      role: "EXECUTIVE"
    }
  });
  const outsiderUser = await prisma.user.create({
    data: {
      orgId: otherOrg.id,
      name: "Inventory Outsider",
      email: "inventory-outsider@test.local",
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
});

after(async () => {
  await prisma.$disconnect();
});

async function newItem(name: string, overrides: Record<string, unknown> = {}) {
  return inventory.createInventoryItem(admin, {
    divisionId: divisionA,
    name,
    unit: "kg",
    ...overrides
  });
}

function receipt(quantity: number, overrides: Record<string, unknown> = {}) {
  return {
    kind: "RECEIPT",
    quantity,
    occurredAt: "2026-12-01T09:00:00.000Z",
    provenance: "PRIMARY",
    ...overrides
  };
}

test("a new item has no stock records and no reorder policy — neither is a zero", async () => {
  const item = await newItem("Layer feed", { reorderLevel: undefined });
  assert.equal(item.stock.balance, 0);
  assert.equal(item.stock.balanceBasis, "NO_MOVEMENTS");
  assert.equal(item.stock.movementCount, 0);
  assert.equal(item.reorder.policy, "NONE");
  assert.equal(item.reorder.belowReorder, null);
  assert.equal(item.reorderLevel, null);
  assert.deepEqual(await auditActionsFor(item.id), ["inventory.item.create"]);
});

test("stock changes only through the ledger, and history is appended", async () => {
  const item = await newItem("Packaging sacks", { unit: "unit", reorderLevel: 100 });

  const first = await inventory.recordMovement(admin, item.id, receipt(40));
  assert.equal(first.stock.balance, 40);

  const second = await inventory.recordMovement(admin, item.id, receipt(60));
  assert.equal(second.stock.balance, 100);
  assert.equal(second.stock.movementCount, 2);

  const issued = await inventory.recordMovement(admin, item.id, receipt(25, { kind: "ISSUE" }));
  assert.equal(issued.stock.balance, 75);
  assert.equal(issued.stock.movementCount, 3);

  const surplus = await inventory.recordMovement(admin, item.id, receipt(5, { kind: "SURPLUS" }));
  assert.equal(surplus.stock.balance, 80);

  const writtenOff = await inventory.recordMovement(admin, item.id, receipt(2, { kind: "ADJUSTMENT" }));
  assert.equal(writtenOff.stock.balance, 78);

  // Four movements later the ledger still holds every row; the balance is derived.
  assert.equal(writtenOff.stock.movementCount, 5);
  assert.equal(await prisma.inventoryMovement.count({ where: { itemId: item.id } }), 5);

  const detail = await inventory.inventoryDetail(admin, item.id);
  assert.equal(detail.reorder.policy, "SET");
  assert.equal(detail.reorder.belowReorder, true);
  assert.equal(detail.reorder.shortfall, 22);
});

test("a derived balance is not a confirmed balance until a human decides", async () => {
  const item = await newItem("Mineral premix");
  const recorded = await inventory.recordMovement(admin, item.id, receipt(30));
  assert.equal(recorded.stock.balance, 30);
  assert.equal(recorded.stock.verifiedBalance, 0);

  const movementId = recorded.movement.id;
  const verified = await inventory.decideMovement(admin, item.id, movementId, {
    decision: "VERIFIED",
    evidenceRef: "GDN-2026-12-01"
  });
  assert.equal(verified.stock.balance, 30);
  assert.equal(verified.stock.verifiedBalance, 30);

  await rejected(
    inventory.decideMovement(admin, item.id, movementId, { decision: "VERIFIED", evidenceRef: "GDN-again" }),
    409,
    /already confirmed/
  );

  const disputed = await inventory.decideMovement(admin, item.id, movementId, {
    decision: "DISPUTED",
    evidenceRef: "count-variance"
  });
  // The row still counts toward the recorded balance; it stops counting as confirmed.
  assert.equal(disputed.stock.balance, 30);
  assert.equal(disputed.stock.verifiedBalance, 0);

  const actions = await auditActionsFor(movementId);
  assert.deepEqual(actions, [
    "inventory.movement.record",
    "inventory.movement.verify",
    "inventory.movement.dispute"
  ]);
});

test("a reconstructed movement must name its source", async () => {
  const item = await newItem("Reconstructed consumables");
  await rejected(
    inventory.recordMovement(admin, item.id, receipt(5, { provenance: "RECONSTRUCTED" })),
    400,
    /must record the source/
  );
  await rejected(
    inventory.recordMovement(admin, item.id, receipt(5, { provenance: "IMPORTED", sourceRef: "   " })),
    400,
    /must record the source/
  );
  const accepted = await inventory.recordMovement(
    admin,
    item.id,
    receipt(5, { provenance: "RECONSTRUCTED", sourceRef: "RECON_09_inventory.csv" })
  );
  assert.equal(accepted.stock.balance, 5);
  assert.equal(accepted.movement.verification, "PENDING");
});

test("a movement in another unit, or an inexact quantity, is refused rather than converted", async () => {
  const item = await newItem("Diesel", { unit: "litres" });
  assert.equal(item.unit, "litres");

  // The unit is server-owned; a client cannot post one at all.
  await rejected(inventory.recordMovement(admin, item.id, receipt(5, { unit: "kg" })), 400);
  await rejected(inventory.recordMovement(admin, item.id, receipt(0.0004)), 400, /without rounding/);
  await rejected(inventory.recordMovement(admin, item.id, receipt(0)), 400);
  await rejected(inventory.recordMovement(admin, item.id, receipt(-4)), 400);

  const accepted = await inventory.recordMovement(admin, item.id, receipt(0.001));
  assert.equal(accepted.stock.balance, 0.001);
});

test("a future-dated movement is refused", async () => {
  const item = await newItem("Future stock");
  const future = new Date(Date.now() + 86_400_000).toISOString();
  await rejected(inventory.recordMovement(admin, item.id, receipt(1, { occurredAt: future })), 400, /future/);
});

test("a duplicate SKU in the same division is refused; another division may reuse it", async () => {
  await newItem("SKU item one", { sku: "SKU-1" });
  await rejected(newItem("SKU item two", { sku: "SKU-1" }), 409, /already uses that SKU/);
  const other = await inventory.createInventoryItem(admin, {
    divisionId: divisionB,
    name: "SKU item three",
    unit: "kg",
    sku: "SKU-1"
  });
  assert.equal(other.sku, "SKU-1");
});

test("only operations roles write; a read-only role and a guest role cannot", async () => {
  const item = await newItem("Access item");
  await rejected(inventory.recordMovement(marketing, item.id, receipt(1)), 403);
  await rejected(inventory.recordMovement(executive, item.id, receipt(1)), 403);
  await rejected(
    inventory.createInventoryItem(marketing, { divisionId: divisionA, name: "Nope", unit: "kg" }),
    403
  );
  // Executive may read what operations recorded.
  const read = await inventory.inventoryDetail(executive, item.id);
  assert.equal(read.id, item.id);
});

test("a manager without access to the division is refused, and another organisation sees nothing", async () => {
  const inA = await newItem("Division A item");
  const inB = await inventory.createInventoryItem(admin, {
    divisionId: divisionB,
    name: "Division B item",
    unit: "kg"
  });

  assert.equal((await inventory.inventoryDetail(manager, inA.id)).id, inA.id);
  await rejected(inventory.inventoryDetail(manager, inB.id), 403);

  // Another organisation's administrator is org-wide, so division access alone
  // would pass: the row is concealed instead.
  await rejected(inventory.inventoryDetail(outsider, inA.id), 404);
  await rejected(inventory.recordMovement(outsider, inA.id, receipt(1)), 404);
  await rejected(
    inventory.createInventoryItem(outsider, { divisionId: divisionA, name: "Cross-org", unit: "kg" }),
    404
  );

  const managerList = await inventory.listInventory(manager, {});
  const managerIds = managerList.items.map((row) => row.id);
  assert.ok(managerIds.includes(inA.id), "the manager sees their own division's item");
  assert.ok(!managerIds.includes(inB.id), "the manager does not see another division's item");
});

test("a movement is only addressable through the item that owns it", async () => {
  const first = await newItem("Owner item");
  const second = await newItem("Other item");
  const recorded = await inventory.recordMovement(admin, first.id, receipt(3));

  await rejected(
    inventory.decideMovement(admin, second.id, recorded.movement.id, {
      decision: "VERIFIED",
      evidenceRef: "wrong-item"
    }),
    404
  );
});

test("the below-reorder filter never reports an item with no policy", async () => {
  await inventory.createInventoryItem(admin, { divisionId: divisionA, name: "No policy item", unit: "kg" });
  const policyItem = await inventory.createInventoryItem(admin, {
    divisionId: divisionA,
    name: "Policy item",
    unit: "kg",
    reorderLevel: 50
  });
  await inventory.recordMovement(admin, policyItem.id, receipt(10));

  const listed = await inventory.listInventory(admin, { belowReorder: true });
  assert.ok(listed.items.every((row) => row.reorder.policy === "SET"));
  assert.ok(listed.items.some((row) => row.id === policyItem.id));
  assert.ok(listed.summary.withoutPolicyCount >= 1);
  assert.ok(listed.summary.neverMovedCount >= 1);
});

test("the ledger is the only source of a balance: no stored column can drift", async () => {
  const columns = await prisma.$queryRaw<{ column_name: string }[]>`
    SELECT column_name FROM information_schema.columns WHERE table_name = 'InventoryItem'
  `;
  const names = columns.map((column) => column.column_name);
  assert.ok(!names.includes("quantity"), "InventoryItem must not store a balance");
  assert.ok(!names.includes("balance"), "InventoryItem must not store a balance");
  assert.ok(names.includes("reorderLevel"));
});
