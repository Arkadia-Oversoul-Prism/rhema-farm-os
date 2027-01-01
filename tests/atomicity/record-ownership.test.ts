import { before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { prisma } from "../../src/lib/db";
import * as assets from "../../src/lib/services/assets";
import * as finance from "../../src/lib/services/finance";
import * as feed from "../../src/lib/services/feed";
import * as sales from "../../src/lib/services/sales";
import { ApiError } from "../../src/lib/errors";
import type { Actor } from "../../src/lib/permissions";

/**
 * End-to-end proof of the ownerless-record rule against a real PostgreSQL.
 *
 * The pre-repair shape authorised creation only when a division was supplied
 * (`if (data.divisionId) await assertDivisionAccess(...)`) and then wrote
 * `divisionId: data.divisionId`, so omitting the field wrote a row with no
 * owner. That row is invisible to every division-scoped read filter and skipped
 * by every `if (record.divisionId) assertDivisionAccess(...)` guard. Each test
 * below is the exact operation that used to succeed.
 */

let admin: Actor;
let manager: Actor;
let divisionOne: string;
let divisionTwo: string;
let ingredientId: string;

function refusal(operation: () => Promise<unknown>): Promise<unknown> {
  return assert.rejects(
    operation,
    (error: unknown) => error instanceof ApiError && error.status === 403,
    "the operation must fail closed with 403"
  );
}

before(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for the atomicity tests.");
  execFileSync("npx", ["prisma", "migrate", "reset", "--force", "--skip-generate", "--skip-seed"], {
    env: process.env,
    stdio: "pipe"
  });

  const org = await prisma.organisation.create({ data: { name: "Ownership Test Farm", currency: "NGN" } });
  const one = await prisma.division.create({ data: { orgId: org.id, name: "Poultry", code: "P1" } });
  const two = await prisma.division.create({ data: { orgId: org.id, name: "Feed Mill", code: "F1" } });
  divisionOne = one.id;
  divisionTwo = two.id;

  const adminUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Ownership Admin",
      email: "ownership-admin@test.local",
      passwordHash: "not-used-in-tests",
      role: "ADMIN",
      canAccessRecipes: true,
      canAccessFinance: true
    }
  });
  // The Chief of Operations: writes assets, products and stock, and is not
  // organisation-wide. This is the actor the defect was reachable by.
  const managerUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Ownership Manager",
      email: "ownership-manager@test.local",
      passwordHash: "not-used-in-tests",
      role: "OPERATIONS_MANAGER",
      canAccessFinance: true,
      divisionAccess: { create: [{ divisionId: divisionOne, level: "WRITE" }] }
    }
  });

  admin = { id: adminUser.id, name: adminUser.name, role: "ADMIN", canAccessRecipes: true, canAccessFinance: true };
  manager = {
    id: managerUser.id,
    name: managerUser.name,
    role: "OPERATIONS_MANAGER",
    canAccessRecipes: false,
    canAccessFinance: true
  };

  const ingredient = await prisma.ingredient.create({ data: { name: "Ownership maize", unit: "kg" } });
  ingredientId = ingredient.id;
});

async function ownerlessCounts() {
  const [assetCount, productCount, transactionCount, movementCount] = await Promise.all([
    prisma.asset.count({ where: { divisionId: null } }),
    prisma.product.count({ where: { divisionId: null } }),
    prisma.transaction.count({ where: { divisionId: null } }),
    prisma.stockMovement.count({ where: { divisionId: null } })
  ]);
  return { assetCount, productCount, transactionCount, movementCount };
}

test("the operations manager still records an asset in a division it works in", async () => {
  const asset = await assets.createAsset(manager, { divisionId: divisionOne, name: "Tractor", category: "VEHICLE" });
  assert.equal(asset.divisionId, divisionOne);
  const visible = await assets.listAssets(manager);
  assert.ok(visible.some((row) => row.id === asset.id), "the record the actor wrote must be readable by that actor");
});

test("the operations manager cannot create an asset with no division", async () => {
  await refusal(() => assets.createAsset(manager, { name: "Ownerless tractor", category: "VEHICLE" }));
  assert.equal(await prisma.asset.count({ where: { name: "Ownerless tractor" } }), 0, "no partial row may survive");
});

test("the operations manager cannot create a product with no division", async () => {
  await refusal(() => sales.createProduct(manager, { name: "Ownerless eggs", category: "PRODUCE", price: 500 }));
  assert.equal(await prisma.product.count({ where: { name: "Ownerless eggs" } }), 0);
});

test("the operations manager cannot create a transaction with no division", async () => {
  await refusal(() =>
    finance.createTransaction(manager, {
      type: "EXPENSE",
      amount: 1000,
      occurredAt: "2026-12-30",
      description: "Ownerless fuel"
    })
  );
  assert.equal(await prisma.transaction.count({ where: { description: "Ownerless fuel" } }), 0);
});

test("the operations manager cannot record stock with no division", async () => {
  await refusal(() =>
    feed.recordIngredientStock(manager, { ingredientId, kind: "INGREDIENT_IN", quantity: 10 })
  );
  assert.equal(await prisma.stockMovement.count({ where: { ingredientId, divisionId: null } }), 0);
});

test("an organisation-wide actor keeps its organisation-level record", async () => {
  const asset = await assets.createAsset(admin, { name: "Shared generator", category: "EQUIPMENT" });
  assert.equal(asset.divisionId, null, "an org-wide actor's organisation-level record legitimately has no division");

  const transaction = await finance.createTransaction(admin, {
    type: "EXPENSE",
    amount: 250,
    occurredAt: "2026-12-30",
    description: "Organisation-wide levy"
  });
  assert.equal(transaction.divisionId, null);
});

test("the rule closes every ownerless write path, leaving no unowned row behind", async () => {
  const counts = await ownerlessCounts();
  // The only ownerless rows are the two the org-wide actor deliberately created.
  assert.equal(counts.assetCount, 1, "exactly the administrator's organisation-level asset");
  assert.equal(counts.transactionCount, 1, "exactly the administrator's organisation-level transaction");
  assert.equal(counts.productCount, 0, "no ownerless product may exist");
  assert.equal(counts.movementCount, 0, "no ownerless stock movement may exist");
});
