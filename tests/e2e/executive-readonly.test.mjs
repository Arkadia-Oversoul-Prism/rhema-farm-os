import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { ADMIN, TEST_DATABASE_URL, createCookieClient, prepareDatabase, startApp, waitForApp } from "./harness.mjs";

const PORT = Number(process.env.EXEC_TEST_PORT || 3214);
const BASE = `http://127.0.0.1:${PORT}`;

let app;
let db;
let admin;
let rab;
let suffix;
let targetTransaction;
let historicalExecutive;
let noFlagsExecutive;

before(async () => {
  prepareDatabase();
  db = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
  app = startApp({ port: PORT });
  await waitForApp(BASE);
  admin = createCookieClient(BASE);
  const signedIn = await admin.signIn(ADMIN.email, ADMIN.password);
  assert.equal(signedIn.authenticated, true);

  const divisions = await admin.json("GET", "/api/divisions");
  assert.equal(divisions.status, 200);
  rab = divisions.data.find((row) => row.code === "RAB");
  assert.ok(rab);
  suffix = Date.now().toString();

  const target = await admin.json("POST", "/api/finance/transactions", {
    type: "INCOME",
    amount: 10,
    occurredAt: "2026-01-02",
    description: `Executive read-only target ${suffix}`
  });
  assert.equal(target.status, 201, JSON.stringify(target.data));
  targetTransaction = target.data;

  const category = await admin.json("POST", "/api/finance/categories", {
    name: `Admin category ${suffix}`,
    type: "INCOME"
  });
  assert.equal(category.status, 201, JSON.stringify(category.data));

  const ingredient = await admin.json("POST", "/api/feed/ingredients", {
    name: `Admin ingredient ${suffix}`,
    unit: "kg"
  });
  assert.equal(ingredient.status, 201, JSON.stringify(ingredient.data));
  const recipe = await admin.json("POST", "/api/feed/recipes", {
    name: `Admin recipe ${suffix}`,
    items: [{ ingredientId: ingredient.data.id, quantity: 1 }]
  });
  assert.equal(recipe.status, 201, JSON.stringify(recipe.data));

  const historical = await admin.json("POST", "/api/users", {
    name: "Historical Executive",
    email: `historical-executive-${suffix}@test.local`,
    password: "historical-executive-password-123",
    role: "EXECUTIVE"
  });
  assert.equal(historical.status, 201, JSON.stringify(historical.data));
  historicalExecutive = await db.user.update({
    where: { id: historical.data.id },
    data: { canAccessFinance: true, canAccessRecipes: true }
  });

  const noFlags = await admin.json("POST", "/api/users", {
    name: "No Flags Executive",
    email: `no-flags-executive-${suffix}@test.local`,
    password: "no-flags-executive-password-123",
    role: "EXECUTIVE"
  });
  assert.equal(noFlags.status, 201, JSON.stringify(noFlags.data));
  noFlagsExecutive = noFlags.data;
});

after(async () => {
  app?.stop();
  await db?.$disconnect();
});

test("EXECUTIVE cannot be created with finance or recipe write flags", async () => {
  const email = `rejected-executive-${suffix}@test.local`;
  const response = await admin.json("POST", "/api/users", {
    name: "Rejected Executive",
    email,
    password: "rejected-executive-password-123",
    role: "EXECUTIVE",
    canAccessFinance: true,
    canAccessRecipes: true
  });
  assert.equal(response.status, 400, JSON.stringify(response.data));
  assert.equal(await db.user.findUnique({ where: { email } }), null);

  const stored = await db.user.findUniqueOrThrow({ where: { id: noFlagsExecutive.id } });
  assert.equal(stored.canAccessFinance, false);
  assert.equal(stored.canAccessRecipes, false);
});

test("a flag-bearing historical EXECUTIVE remains read-only", async () => {
  const cookie = createCookieClient(BASE);
  const signedIn = await cookie.signIn(historicalExecutive.email, "historical-executive-password-123");
  assert.equal(signedIn.authenticated, true);

  const financeRead = await cookie.json("GET", "/api/finance/transactions");
  assert.equal(financeRead.status, 200);
  const recipeRead = await cookie.json("GET", "/api/feed/recipes");
  assert.equal(recipeRead.status, 200);

  const auditActions = [
    "finance.category.create",
    "finance.transaction.create",
    "finance.transaction.reverse",
    "recipe.create"
  ];
  const auditBefore = Object.fromEntries(
    await Promise.all(auditActions.map(async (action) => [action, await db.auditEvent.count({ where: { action } })]))
  );

  const transactionDescription = `Executive transaction ${suffix}`;
  const transaction = await cookie.json("POST", "/api/finance/transactions", {
    type: "EXPENSE",
    amount: 1,
    occurredAt: "2026-01-03",
    description: transactionDescription
  });
  assert.equal(transaction.status, 403, JSON.stringify(transaction.data));
  assert.equal(await db.transaction.count({ where: { description: transactionDescription } }), 0);

  const categoryName = `Executive category ${suffix}`;
  const category = await cookie.json("POST", "/api/finance/categories", {
    name: categoryName,
    type: "INCOME"
  });
  assert.equal(category.status, 403, JSON.stringify(category.data));
  assert.equal(await db.financialCategory.count({ where: { name: categoryName } }), 0);

  const beforeTransactionCount = await db.transaction.count();
  const beforeReverseAudit = await db.auditEvent.count({ where: { action: "finance.transaction.reverse" } });
  const beforeOriginal = await db.transaction.findUniqueOrThrow({ where: { id: targetTransaction.id } });
  const reversal = await cookie.json("POST", `/api/finance/transactions/${targetTransaction.id}/reverse`, {
    reason: "executive attempt"
  });
  assert.equal(reversal.status, 403, JSON.stringify(reversal.data));
  assert.equal(await db.transaction.count(), beforeTransactionCount);
  assert.equal(
    await db.auditEvent.count({ where: { action: "finance.transaction.reverse" } }),
    beforeReverseAudit
  );
  const afterOriginal = await db.transaction.findUniqueOrThrow({ where: { id: targetTransaction.id } });
  assert.deepEqual(
    {
      amount: afterOriginal.amount.toString(),
      description: afterOriginal.description,
      customerId: afterOriginal.customerId,
      supplierId: afterOriginal.supplierId,
      orderId: afterOriginal.orderId,
      reviewStatus: afterOriginal.reviewStatus,
      reversesTransactionId: afterOriginal.reversesTransactionId
    },
    {
      amount: beforeOriginal.amount.toString(),
      description: beforeOriginal.description,
      customerId: beforeOriginal.customerId,
      supplierId: beforeOriginal.supplierId,
      orderId: beforeOriginal.orderId,
      reviewStatus: beforeOriginal.reviewStatus,
      reversesTransactionId: beforeOriginal.reversesTransactionId
    }
  );

  const review = await cookie.json("POST", `/api/finance/transactions/${targetTransaction.id}/review`, {
    reviewStatus: "VERIFIED",
    note: "executive attempt"
  });
  assert.equal(review.status, 403, JSON.stringify(review.data));
  assert.equal(
    (await db.transaction.findUniqueOrThrow({ where: { id: targetTransaction.id } })).reviewStatus,
    beforeOriginal.reviewStatus
  );

  const recipeName = `Executive recipe ${suffix}`;
  const ingredient = await db.ingredient.findFirstOrThrow({ where: { name: `Admin ingredient ${suffix}` } });
  const recipe = await cookie.json("POST", "/api/feed/recipes", {
    name: recipeName,
    items: [{ ingredientId: ingredient.id, quantity: 1 }]
  });
  assert.equal(recipe.status, 403, JSON.stringify(recipe.data));
  assert.equal(await db.recipe.count({ where: { name: recipeName } }), 0);

  for (const action of auditActions) {
    assert.equal(await db.auditEvent.count({ where: { action } }), auditBefore[action], action);
  }

  const afterAttempts = await db.user.findUniqueOrThrow({ where: { id: historicalExecutive.id } });
  assert.equal(afterAttempts.canAccessFinance, true);
  assert.equal(afterAttempts.canAccessRecipes, true);
});

test("finance and recipe reads remain governed for executives without flags", async () => {
  const cookie = createCookieClient(BASE);
  const signedIn = await cookie.signIn(noFlagsExecutive.email, "no-flags-executive-password-123");
  assert.equal(signedIn.authenticated, true);

  assert.equal((await cookie.json("GET", "/api/finance/transactions")).status, 200);
  assert.equal((await cookie.json("GET", "/api/finance/categories")).status, 200);
  assert.equal((await cookie.json("GET", "/api/feed/recipes")).status, 403);
});

test("ADMIN and eligible operational roles retain finance and recipe writes", async () => {
  const managerEmail = `finance-manager-${suffix}@test.local`;
  const manager = await admin.json("POST", "/api/users", {
    name: "Finance Manager",
    email: managerEmail,
    password: "finance-manager-password-123",
    role: "OPERATIONS_MANAGER",
    divisionIds: [rab.id],
    canAccessFinance: true,
    canAccessRecipes: true
  });
  assert.equal(manager.status, 201, JSON.stringify(manager.data));

  const cookie = createCookieClient(BASE);
  const signedIn = await cookie.signIn(managerEmail, "finance-manager-password-123");
  assert.equal(signedIn.authenticated, true);

  const transaction = await cookie.json("POST", "/api/finance/transactions", {
    type: "EXPENSE",
    divisionId: rab.id,
    amount: 2,
    occurredAt: "2026-01-04",
    description: `Manager transaction ${suffix}`
  });
  assert.equal(transaction.status, 201, JSON.stringify(transaction.data));

  const category = await cookie.json("POST", "/api/finance/categories", {
    name: `Manager category ${suffix}`,
    type: "EXPENSE"
  });
  assert.equal(category.status, 201, JSON.stringify(category.data));

  const ingredient = await db.ingredient.findFirstOrThrow({ where: { name: `Admin ingredient ${suffix}` } });
  const recipe = await cookie.json("POST", "/api/feed/recipes", {
    name: `Manager recipe ${suffix}`,
    items: [{ ingredientId: ingredient.id, quantity: 1 }]
  });
  assert.equal(recipe.status, 201, JSON.stringify(recipe.data));
});
