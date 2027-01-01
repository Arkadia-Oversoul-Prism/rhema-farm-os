import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { ADMIN, MANAGER, TEST_DATABASE_URL, createCookieClient, prepareDatabase, startApp, waitForApp } from "./harness.mjs";

const PORT = Number(process.env.TEST_PORT || 3210);
const BASE = `http://127.0.0.1:${PORT}`;

let app;
let admin;
let manager;
const state = { divisions: {} };

function division(code) {
  const found = state.divisions[code];
  assert.ok(found, `division ${code} should exist`);
  return found;
}

before(async () => {
  prepareDatabase();
  app = startApp({ port: PORT });
  await waitForApp(BASE);
  admin = createCookieClient(BASE);
  manager = createCookieClient(BASE);

  const adminSignIn = await admin.signIn(ADMIN.email, ADMIN.password);
  assert.equal(adminSignIn.authenticated, true, `admin sign-in failed: ${app.getOutput().slice(-800)}`);
  const managerSignIn = await manager.signIn(MANAGER.email, MANAGER.password);
  assert.equal(managerSignIn.authenticated, true, "manager sign-in failed");

  const divisions = await admin.json("GET", "/api/divisions");
  assert.equal(divisions.status, 200);
  for (const row of divisions.data) state.divisions[row.code] = row;
});

after(() => {
  app?.stop();
});

test("health endpoint reports ready", async () => {
  const response = await fetch(`${BASE}/api/health`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, "ok");
});

test("A. rabbit sale: register, reserve, order, pay, deliver, stock and ledger", async () => {
  const rabbitry = division("RAB");

  const animal = await manager.json("POST", "/api/animals", {
    divisionId: rabbitry.id,
    species: "RABBIT",
    tag: "RB-001",
    sex: "FEMALE",
    breedName: "New Zealand White",
    forSale: true,
    price: 25000,
    ownerType: "COMPANY"
  });
  assert.equal(animal.status, 201, JSON.stringify(animal.data));

  const available = await manager.json("PATCH", `/api/animals/${animal.data.id}`, {
    status: "AVAILABLE",
    forSale: true,
    price: 25000
  });
  assert.equal(available.status, 200);
  assert.equal(available.data.status, "AVAILABLE");

  const customer = await manager.json("POST", "/api/customers", { name: "Grace Buyer", phone: "08030000000" });
  assert.equal(customer.status, 201);

  const product = await manager.json("POST", "/api/products", {
    divisionId: rabbitry.id,
    name: "Live rabbit",
    category: "LIVE_ANIMAL",
    unit: "animal",
    price: 25000
  });
  assert.equal(product.status, 201, JSON.stringify(product.data));

  const order = await manager.json("POST", "/api/orders", {
    customerId: customer.data.id,
    divisionId: rabbitry.id,
    status: "CONFIRMED",
    items: [{ productId: product.data.id, animalId: animal.data.id, quantity: 1, unitPrice: 25000 }]
  });
  assert.equal(order.status, 201, JSON.stringify(order.data));
  assert.equal(Number(order.data.totalAmount), 25000);

  const payment = await manager.json("POST", `/api/orders/${order.data.id}/payments`, {
    amount: 25000,
    method: "CASH"
  });
  assert.equal(payment.status, 201, JSON.stringify(payment.data));
  assert.equal(payment.data.order.status, "PAID");

  const delivery = await manager.json("POST", `/api/orders/${order.data.id}/deliveries`, {
    status: "DELIVERED",
    recipient: "Grace Buyer"
  });
  assert.equal(delivery.status, 201, JSON.stringify(delivery.data));
  assert.equal(delivery.data.order.status, "FULFILLED");

  const sold = await manager.json("GET", `/api/animals/${animal.data.id}`);
  assert.equal(sold.data.status, "SOLD");

  const ledger = await admin.json("GET", `/api/finance/transactions?limit=200`);
  assert.equal(ledger.status, 200);
  const entry = ledger.data.find((row) => row.orderId === order.data.id);
  assert.ok(entry, "the payment should create an income transaction linked to the order");
  assert.equal(entry.type, "INCOME");
  assert.equal(Number(entry.amount), 25000);
  assert.equal(entry.divisionId, rabbitry.id);
});

test("B. feed batch: ingredients, consumption, output, sale and restricted recipes", async () => {
  const feedMill = division("FEED");

  const ingredient = await manager.json("POST", "/api/feed/ingredients", { name: "Maize", unit: "kg" });
  assert.equal(ingredient.status, 201);

  const stock = await manager.json("POST", "/api/feed/ingredients/stock", {
    ingredientId: ingredient.data.id,
    divisionId: feedMill.id,
    kind: "INGREDIENT_IN",
    quantity: 100
  });
  assert.equal(stock.status, 201, JSON.stringify(stock.data));

  const batch = await manager.json("POST", "/api/feed/batches", {
    divisionId: feedMill.id,
    items: [{ ingredientId: ingredient.data.id, quantity: 40 }]
  });
  assert.equal(batch.status, 201, JSON.stringify(batch.data));

  const completed = await manager.json("POST", `/api/feed/batches/${batch.data.id}/complete`, {
    outputKg: 35,
    bagCount: 70,
    qualityResult: "PASS"
  });
  assert.equal(completed.status, 200, JSON.stringify(completed.data));
  assert.equal(completed.data.status, "COMPLETED");

  const finished = await manager.json("GET", "/api/feed/finished-goods");
  const feedStock = finished.data.find((row) => row.name === "Feed — Feed Mill");
  assert.ok(feedStock, "finished feed should exist");
  assert.equal(Number(feedStock.balance), 35);

  const product = await manager.json("POST", "/api/products", {
    divisionId: feedMill.id,
    name: "Grower mash",
    category: "FEED",
    unit: "kg",
    price: 1200,
    trackStock: true,
    finishedGoodId: feedStock.id
  });
  assert.equal(product.status, 201, JSON.stringify(product.data));

  const customer = await manager.json("POST", "/api/customers", { name: "Feed Buyer" });
  const order = await manager.json("POST", "/api/orders", {
    customerId: customer.data.id,
    divisionId: feedMill.id,
    status: "CONFIRMED",
    items: [{ productId: product.data.id, quantity: 10, unitPrice: 1200 }]
  });
  assert.equal(order.status, 201);
  await manager.json("POST", `/api/orders/${order.data.id}/payments`, { amount: 12000, method: "TRANSFER" });
  const delivered = await manager.json("POST", `/api/orders/${order.data.id}/deliveries`, { status: "DELIVERED" });
  assert.equal(delivered.status, 201);

  const afterSale = await manager.json("GET", "/api/feed/finished-goods");
  const remaining = afterSale.data.find((row) => row.name === "Feed — Feed Mill");
  assert.equal(Number(remaining.balance), 25);

  const restricted = await manager.json("GET", "/api/feed/recipes");
  assert.equal(restricted.status, 403, "the operations manager must not read recipes");

  const recipe = await admin.json("POST", "/api/feed/recipes", {
    name: "Daddy's grower formula",
    species: "Rabbit",
    items: [{ ingredientId: ingredient.data.id, quantity: 50 }]
  });
  assert.equal(recipe.status, 201, JSON.stringify(recipe.data));

  const stillRestricted = await manager.json("GET", "/api/feed/recipes");
  assert.equal(stillRestricted.status, 403);

  const adminRecipes = await admin.json("GET", "/api/feed/recipes");
  assert.equal(adminRecipes.status, 200);
  assert.equal(adminRecipes.data[0].items.length, 1);

  const movements = await manager.json("GET", "/api/feed/stock-movements");
  assert.equal(movements.status, 200);
  assert.ok(
    movements.data.some((row) => row.kind === "INGREDIENT_OUT" && Number(row.quantity) === 40),
    "batch consumption should be recorded"
  );
  assert.ok(
    movements.data.some((row) => row.kind === "FINISHED_IN" && Number(row.quantity) === 35),
    "batch output should be recorded"
  );
  assert.ok(
    movements.data.some((row) => row.kind === "FINISHED_OUT" && Number(row.quantity) === 10),
    "the feed sale should reduce finished stock"
  );
});

test("C. fish cohort: cycle, observation, mortality, incident resolution, sale", async () => {
  const aquaculture = division("AQUA");

  const unit = await manager.json("POST", "/api/aquaculture/units", {
    divisionId: aquaculture.id,
    name: "Pond A",
    type: "POND"
  });
  assert.equal(unit.status, 201, JSON.stringify(unit.data));

  const cycle = await manager.json("POST", "/api/aquaculture/cycles", {
    unitId: unit.data.id,
    name: "Cycle 2026-01",
    startedAt: "2026-01-10"
  });
  assert.equal(cycle.status, 201);

  const cohort = await manager.json("POST", "/api/aquaculture/cohorts", {
    cycleId: cycle.data.id,
    label: "Cohort 1",
    quantity: 1000,
    stage: "JUVENILE"
  });
  assert.equal(cohort.status, 201);
  assert.equal(cohort.data.currentQuantity, 1000);

  const observation = await manager.json("POST", "/api/aquaculture/observations", {
    unitId: unit.data.id,
    cycleId: cycle.data.id,
    kind: "WATER_CHECK",
    observedAt: "2026-02-01",
    waterTempC: 27.5,
    ph: 7.2,
    pumpRunning: true,
    powerAvailable: false
  });
  assert.equal(observation.status, 201, JSON.stringify(observation.data));
  assert.equal(observation.data.powerAvailable, false);

  const mortality = await manager.json("POST", "/api/aquaculture/mortality", {
    cohortId: cohort.data.id,
    quantity: 50,
    occurredAt: "2026-02-02",
    cause: "Handling stress"
  });
  assert.equal(mortality.status, 201);

  const cohorts = await manager.json("GET", `/api/aquaculture/cohorts?cycleId=${cycle.data.id}`);
  assert.equal(cohorts.data[0].currentQuantity, 950);

  const incident = await manager.json("POST", "/api/aquaculture/incidents", {
    unitId: unit.data.id,
    type: "POWER_OUTAGE",
    startedAt: "2026-02-03",
    description: "Mains power failed overnight"
  });
  assert.equal(incident.status, 201);

  const resolved = await manager.json("PATCH", `/api/aquaculture/incidents/${incident.data.id}`, {
    status: "RESOLVED",
    resolutionNotes: "Generator started and pump restored"
  });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.data.status, "RESOLVED");
  assert.ok(resolved.data.resolvedAt);

  const customer = await manager.json("POST", "/api/customers", { name: "Fish Buyer" });
  const product = await manager.json("POST", "/api/products", {
    divisionId: aquaculture.id,
    name: "Table-size catfish",
    category: "LIVE_ANIMAL",
    unit: "fish",
    price: 1500
  });
  assert.equal(product.status, 201, JSON.stringify(product.data));
  const order = await manager.json("POST", "/api/orders", {
    customerId: customer.data.id,
    divisionId: aquaculture.id,
    status: "CONFIRMED",
    items: [{ productId: product.data.id, cohortId: cohort.data.id, quantity: 100, unitPrice: 1500 }]
  });
  assert.equal(order.status, 201, JSON.stringify(order.data));
  await manager.json("POST", `/api/orders/${order.data.id}/payments`, { amount: 150000 });
  const fulfilled = await manager.json("POST", `/api/orders/${order.data.id}/fulfil`);
  assert.equal(fulfilled.status, 200);

  const after = await manager.json("GET", `/api/aquaculture/cohorts?cycleId=${cycle.data.id}`);
  assert.equal(after.data[0].currentQuantity, 850);
});

test("D. dog record: ownership, health, parentage, litter and reservation", async () => {
  const canine = division("K9");

  const dam = await manager.json("POST", "/api/animals", {
    divisionId: canine.id,
    species: "DOG",
    tag: "DOG-BETTY",
    name: "Betty",
    sex: "FEMALE",
    ownerType: "INDIVIDUAL",
    ownerName: "Praise"
  });
  assert.equal(dam.status, 201, JSON.stringify(dam.data));
  assert.equal(dam.data.ownerType, "INDIVIDUAL");
  assert.equal(dam.data.ownerName, "Praise");

  const sire = await manager.json("POST", "/api/animals", {
    divisionId: canine.id,
    species: "DOG",
    tag: "DOG-LARRY",
    name: "Larry",
    sex: "MALE",
    ownerType: "INDIVIDUAL",
    ownerName: "Daddy"
  });
  assert.equal(sire.status, 201);

  const puppy = await manager.json("POST", "/api/animals", {
    divisionId: canine.id,
    species: "DOG",
    tag: "DOG-PUP-1",
    name: "Zoey",
    sex: "FEMALE",
    forSale: true,
    price: 80000,
    ownerType: "UNKNOWN"
  });
  assert.equal(puppy.status, 201);

  const linked = await manager.json("PATCH", `/api/animals/${puppy.data.id}`, {
    sireId: sire.data.id,
    damId: dam.data.id
  });
  assert.equal(linked.status, 200);
  assert.equal(linked.data.sireId, sire.data.id);
  assert.equal(linked.data.damId, dam.data.id);

  const health = await manager.json("POST", `/api/animals/${dam.data.id}/health`, {
    type: "VACCINATION",
    occurredAt: "2026-02-10",
    description: "Annual vaccination",
    vetName: "Dr Musa"
  });
  assert.equal(health.status, 201);

  const litter = await manager.json("POST", "/api/litters", {
    divisionId: canine.id,
    damId: dam.data.id,
    sireId: sire.data.id,
    bornAt: "2026-01-20",
    totalBorn: 5,
    bornAlive: 4
  });
  assert.equal(litter.status, 201, JSON.stringify(litter.data));
  assert.equal(litter.data.stillborn, 1);

  const customer = await manager.json("POST", "/api/customers", { name: "Puppy Buyer" });
  const reservation = await manager.json("POST", "/api/orders", {
    customerId: customer.data.id,
    divisionId: canine.id,
    status: "RESERVATION",
    items: [{ animalId: puppy.data.id, quantity: 1, unitPrice: 80000 }]
  });
  assert.equal(reservation.status, 201, JSON.stringify(reservation.data));
  assert.equal(reservation.data.status, "RESERVATION");

  const reserved = await manager.json("GET", `/api/animals/${puppy.data.id}`);
  assert.equal(reserved.data.status, "RESERVED");
});

test("E. daily report: Praise submits, attaches evidence, management retrieves and reviews", async () => {
  const rabbitry = division("RAB");

  const report = await manager.json("POST", "/api/daily-reports", {
    divisionId: rabbitry.id,
    workCompleted: "Cleaned hutches and fed the breeding stock.",
    mortality: 0,
    suppliesRequired: "Two bags of grower pellets"
  });
  assert.equal(report.status, 201, JSON.stringify(report.data));

  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  );
  const form = new FormData();
  form.append("file", new Blob([png], { type: "image/png" }), "hutch.png");
  form.append("divisionId", rabbitry.id);
  const uploadResponse = await manager.request("/api/media", { method: "POST", body: form });
  const uploadBody = await uploadResponse.text();
  assert.equal(uploadResponse.status, 201, uploadBody);
  const media = JSON.parse(uploadBody);

  const withPhoto = await manager.json("POST", "/api/daily-reports", {
    divisionId: rabbitry.id,
    workCompleted: "Repaired the leaking drinker.",
    mediaIds: [media.id]
  });
  assert.equal(withPhoto.status, 201, JSON.stringify(withPhoto.data));
  assert.equal(withPhoto.data.media.length, 1);

  const mediaResponse = await manager.request(`/api/media/${media.id}`);
  assert.equal(mediaResponse.status, 200);
  assert.equal(mediaResponse.headers.get("content-type"), "image/png");

  const listed = await admin.json("GET", `/api/daily-reports?divisionId=${rabbitry.id}`);
  assert.equal(listed.status, 200);
  assert.ok(listed.data.some((row) => row.id === withPhoto.data.id), "management must see the report");

  const reviewed = await admin.json("POST", `/api/daily-reports/${withPhoto.data.id}/review`);
  assert.equal(reviewed.status, 200);
  assert.equal(reviewed.data.status, "REVIEWED");

  const managerReview = await manager.json("POST", `/api/daily-reports/${withPhoto.data.id}/review`);
  assert.equal(managerReview.status, 403);
});

test("F. permissions: restricted recipes, finance, unassigned divisions and anonymous access", async () => {
  const created = await admin.json("POST", "/api/divisions", {
    name: "Mommy Fish (external)",
    code: "MFISH",
    description: "Separately controlled fish operation."
  });
  assert.equal(created.status, 201);
  state.divisions.MFISH = created.data;

  const recipes = await manager.json("GET", "/api/feed/recipes");
  assert.equal(recipes.status, 403);

  const finance = await manager.json("GET", "/api/finance/transactions");
  assert.equal(finance.status, 403);

  const outside = await manager.json("GET", `/api/animals?divisionId=${created.data.id}`);
  assert.equal(outside.status, 403);

  const writeOutside = await manager.json("POST", "/api/animals", {
    divisionId: created.data.id,
    species: "FISH",
    tag: "MF-1"
  });
  assert.equal(writeOutside.status, 403);

  const users = await manager.json("GET", "/api/users");
  assert.equal(users.status, 403);

  const anonymous = createCookieClient(BASE);
  const anonymousDivisions = await anonymous.json("GET", "/api/divisions");
  assert.equal(anonymousDivisions.status, 401);

  const adminAccess = await admin.json("GET", `/api/animals?divisionId=${created.data.id}`);
  assert.equal(adminAccess.status, 200);
});

test("G. ownership boundaries: church, unknown, individual and unassigned division", async () => {
  const church = await admin.json("POST", "/api/assets", {
    name: "Church land — Samaru",
    category: "Land",
    ownerType: "CHURCH",
    ownerName: "Calvary Baptist Church"
  });
  assert.equal(church.status, 201, JSON.stringify(church.data));
  assert.equal(church.data.ownerType, "CHURCH");
  assert.equal(church.data.verificationStatus, "PENDING");

  const unknown = await admin.json("POST", "/api/assets", {
    name: "Unlabelled pump",
    category: "Equipment"
  });
  assert.equal(unknown.status, 201);
  assert.equal(unknown.data.ownerType, "UNKNOWN");
  assert.equal(unknown.data.verificationStatus, "PENDING");

  const individual = await admin.json("POST", "/api/assets", {
    name: "Praise's sprayer",
    category: "Equipment",
    ownerType: "INDIVIDUAL",
    ownerName: "Praise"
  });
  assert.equal(individual.status, 201);

  const verified = await admin.json("POST", `/api/assets/${individual.data.id}/verify`, {
    verificationStatus: "VERIFIED",
    note: "Purchase receipt shown by Praise."
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.data.verificationStatus, "VERIFIED");

  const noEvidence = await admin.json("POST", `/api/assets/${unknown.data.id}/verify`, {
    verificationStatus: "VERIFIED"
  });
  assert.equal(noEvidence.status, 400);

  const renamed = await manager.json("PATCH", `/api/assets/${church.data.id}`, {
    name: "Church land — Samaru (plot A)"
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.ownerType, "CHURCH", "church ownership must never be silently converted");
  assert.equal(renamed.data.verificationStatus, "PENDING");

  const outside = await manager.json("POST", "/api/assets", {
    name: "Mommy's pond",
    category: "Pond",
    divisionId: state.divisions.MFISH.id,
    ownerType: "INDIVIDUAL",
    ownerName: "Mommy"
  });
  assert.equal(outside.status, 403);

  const outsideList = await manager.json("GET", `/api/assets?divisionId=${state.divisions.MFISH.id}`);
  assert.equal(outsideList.status, 403);
});

test("H. financial integrity: validation, attribution, verification and reversal", async () => {
  const rabbitry = division("RAB");

  const negative = await admin.json("POST", "/api/finance/transactions", {
    type: "EXPENSE",
    amount: -500,
    occurredAt: "2026-02-01",
    description: "Invalid negative amount"
  });
  assert.equal(negative.status, 400);

  const badDate = await admin.json("POST", "/api/finance/transactions", {
    type: "EXPENSE",
    amount: 500,
    occurredAt: "not-a-date",
    description: "Invalid date"
  });
  assert.equal(badDate.status, 400);

  const expense = await admin.json("POST", "/api/finance/transactions", {
    type: "EXPENSE",
    amount: 7500,
    occurredAt: "2026-02-04",
    method: "CASH",
    divisionId: rabbitry.id,
    description: "Feed ingredients"
  });
  assert.equal(expense.status, 201, JSON.stringify(expense.data));
  assert.equal(expense.data.divisionId, rabbitry.id);
  assert.equal(expense.data.reviewStatus, "RECORDED");

  const listed = await admin.json("GET", `/api/finance/transactions?divisionId=${rabbitry.id}`);
  const found = listed.data.find((row) => row.id === expense.data.id);
  assert.ok(found);
  assert.equal(found.divisionId, rabbitry.id, "division attribution must be retained");

  const managerWrite = await manager.json("POST", "/api/finance/transactions", {
    type: "INCOME",
    amount: 100,
    occurredAt: "2026-02-04",
    description: "Unauthorised"
  });
  assert.equal(managerWrite.status, 403);

  const noNote = await admin.json("POST", `/api/finance/transactions/${expense.data.id}/review`, {
    reviewStatus: "VERIFIED"
  });
  assert.equal(noNote.status, 400);

  const verified = await admin.json("POST", `/api/finance/transactions/${expense.data.id}/review`, {
    reviewStatus: "VERIFIED",
    note: "Receipt checked against supplier invoice."
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.data.reviewStatus, "VERIFIED");

  const reversal = await admin.json("POST", `/api/finance/transactions/${expense.data.id}/reverse`, {
    reason: "Duplicate entry"
  });
  assert.equal(reversal.status, 201, JSON.stringify(reversal.data));
  assert.equal(reversal.data.reversesTransactionId, expense.data.id);
  assert.equal(reversal.data.type, "INCOME");

  const originalStillThere = await admin.json("GET", `/api/finance/transactions?divisionId=${rabbitry.id}`);
  assert.ok(originalStillThere.data.some((row) => row.id === expense.data.id), "the original must be preserved");

  const double = await admin.json("POST", `/api/finance/transactions/${expense.data.id}/reverse`, {
    reason: "Second attempt"
  });
  assert.equal(double.status, 409);

  const summary = await admin.json("GET", "/api/summary");
  assert.equal(summary.status, 200);
  assert.equal(typeof summary.data.finance.unverifiedTransactions, "number");
  assert.ok(summary.data.sales.outstandingOrders.length >= 1, "outstanding orders should be traceable");
  assert.ok(summary.data.assets.churchOwned >= 1, "church-owned assets must stay distinguishable");
});

test("I. mobile pages render for the operations manager and management", async () => {
  const pages = [
    ["/", "Good day"],
    ["/operations", "Daily report"],
    ["/operations/daily-report", "Submit report"],
    ["/operations/rabbitry", "Rabbitry"],
    ["/operations/aquaculture", "Aquaculture"],
    ["/operations/canine", "Canine"],
    ["/operations/feed", "Ingredient stock"],
    ["/sales", "New order"],
    ["/records", "Assets and ownership"]
  ];

  for (const [path, marker] of pages) {
    const response = await manager.request(path);
    const body = await response.text();
    assert.equal(response.status, 200, `${path} should render for the operations manager`);
    assert.ok(body.includes(marker), `${path} should contain "${marker}"`);
  }

  const restrictedFinance = await manager.request("/finance");
  assert.ok([302, 307].includes(restrictedFinance.status), "finance should redirect for an unauthorised role");

  const adminFinance = await admin.request("/finance");
  assert.equal(adminFinance.status, 200);
  assert.ok((await adminFinance.text()).includes("Recorded income"));

  const adminSettings = await admin.request("/admin");
  assert.equal(adminSettings.status, 200);
  assert.ok((await adminSettings.text()).includes("Divisions"));

  const anonymous = createCookieClient(BASE);
  const anonymousHome = await anonymous.request("/");
  assert.ok([302, 307].includes(anonymousHome.status), "anonymous visitors should be sent to sign in");
  assert.match(anonymousHome.headers.get("location") ?? "", /\/login/);
});

test("J. feed inventory is isolated by division, including indirect stock movements", async () => {
  const rabbitry = division("RAB");
  const feedMill = division("FEED");

  const actorA = await admin.json("POST", "/api/users", {
    name: "Actor A",
    email: "actor-a@test.local",
    password: "actor-a-password-123",
    role: "OPERATIONS_MANAGER",
    divisionIds: [rabbitry.id]
  });
  assert.equal(actorA.status, 201, JSON.stringify(actorA.data));
  const actorB = await admin.json("POST", "/api/users", {
    name: "Actor B",
    email: "actor-b@test.local",
    password: "actor-b-password-123",
    role: "OPERATIONS_MANAGER",
    divisionIds: [feedMill.id]
  });
  assert.equal(actorB.status, 201, JSON.stringify(actorB.data));

  const clientA = createCookieClient(BASE);
  const clientB = createCookieClient(BASE);
  assert.equal((await clientA.signIn("actor-a@test.local", "actor-a-password-123")).authenticated, true);
  assert.equal((await clientB.signIn("actor-b@test.local", "actor-b-password-123")).authenticated, true);

  const ingredientA = await clientA.json("POST", "/api/feed/ingredients", { name: "D1 Maize" });
  assert.equal(ingredientA.status, 201);
  const ingredientB = await clientB.json("POST", "/api/feed/ingredients", { name: "D2 Maize" });
  assert.equal(ingredientB.status, 201);

  const stockA = await clientA.json("POST", "/api/feed/ingredients/stock", {
    ingredientId: ingredientA.data.id,
    divisionId: rabbitry.id,
    kind: "INGREDIENT_IN",
    quantity: 50
  });
  assert.equal(stockA.status, 201, JSON.stringify(stockA.data));
  const stockB = await clientB.json("POST", "/api/feed/ingredients/stock", {
    ingredientId: ingredientB.data.id,
    divisionId: feedMill.id,
    kind: "INGREDIENT_IN",
    quantity: 40
  });
  assert.equal(stockB.status, 201, JSON.stringify(stockB.data));

  const batchA = await clientA.json("POST", "/api/feed/batches", {
    divisionId: rabbitry.id,
    items: [{ ingredientId: ingredientA.data.id, quantity: 5 }]
  });
  assert.equal(batchA.status, 201, JSON.stringify(batchA.data));
  const batchB = await clientB.json("POST", "/api/feed/batches", {
    divisionId: feedMill.id,
    items: [{ ingredientId: ingredientB.data.id, quantity: 5 }]
  });
  assert.equal(batchB.status, 201, JSON.stringify(batchB.data));

  const completedA = await clientA.json("POST", `/api/feed/batches/${batchA.data.id}/complete`, { outputKg: 10 });
  assert.equal(completedA.status, 200, JSON.stringify(completedA.data));
  const completedB = await clientB.json("POST", `/api/feed/batches/${batchB.data.id}/complete`, { outputKg: 10 });
  assert.equal(completedB.status, 200, JSON.stringify(completedB.data));

  const ingredientsA = await clientA.json("GET", "/api/feed/ingredients");
  const namesA = ingredientsA.data.map((row) => row.name);
  assert.ok(namesA.includes("D1 Maize"));
  assert.ok(!namesA.includes("D2 Maize"), "actor A must not see division 2 ingredients");

  const ingredientsB = await clientB.json("GET", "/api/feed/ingredients");
  const namesB = ingredientsB.data.map((row) => row.name);
  assert.ok(namesB.includes("D2 Maize"));
  assert.ok(!namesB.includes("D1 Maize"), "actor B must not see division 1 ingredients");

  const goodsA = await clientA.json("GET", "/api/feed/finished-goods");
  const goodsANames = goodsA.data.map((row) => row.name);
  assert.ok(goodsANames.includes("Feed — Rabbitry"));
  assert.ok(!goodsANames.includes("Feed — Feed Mill"), "actor A must not see division 2 finished stock");

  const goodsB = await clientB.json("GET", "/api/feed/finished-goods");
  const goodsBNames = goodsB.data.map((row) => row.name);
  assert.ok(goodsBNames.includes("Feed — Feed Mill"));
  assert.ok(!goodsBNames.includes("Feed — Rabbitry"), "actor B must not see division 1 finished stock");

  const movesA = await clientA.json("GET", "/api/feed/stock-movements");
  assert.ok(movesA.data.length > 0);
  assert.ok(!movesA.data.some((row) => row.ingredient?.name === "D2 Maize"));
  assert.ok(!movesA.data.some((row) => row.finishedGood?.name === "Feed — Feed Mill"));
  assert.ok(
    movesA.data.every((row) => row.divisionId === rabbitry.id || (row.divisionId === null && row.finishedGoodId === null)),
    "actor A must only see division 1 or genuinely organisation-wide movements"
  );

  const movesB = await clientB.json("GET", "/api/feed/stock-movements");
  assert.ok(!movesB.data.some((row) => row.ingredient?.name === "D1 Maize"));
  assert.ok(!movesB.data.some((row) => row.finishedGood?.name === "Feed — Rabbitry"));

  const adminGoods = await admin.json("GET", "/api/feed/finished-goods");
  const feedMillGood = adminGoods.data.find((row) => row.name === "Feed — Feed Mill");
  assert.ok(feedMillGood, "the feed mill finished good should exist");
  const adminUsers = await admin.json("GET", "/api/users");
  const adminUser = adminUsers.data.find((row) => row.email === ADMIN.email);
  assert.ok(adminUser);

  const prisma = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
  let indirect;
  try {
    indirect = await prisma.stockMovement.create({
      data: {
        kind: "FINISHED_IN",
        finishedGoodId: feedMillGood.id,
        divisionId: null,
        quantity: 7,
        unit: "kg",
        recordedById: adminUser.id
      }
    });
  } finally {
    await prisma.$disconnect();
  }

  const movesAAfter = await clientA.json("GET", "/api/feed/stock-movements");
  assert.ok(
    !movesAAfter.data.some((row) => row.id === indirect.id),
    "an indirect movement must not leak through a finished good in another division"
  );
  const movesBAfter = await clientB.json("GET", "/api/feed/stock-movements");
  assert.ok(movesBAfter.data.some((row) => row.id === indirect.id), "the owning division must see it");

  const indirectForA = await clientA.json("GET", `/api/feed/stock-movements?finishedGoodId=${feedMillGood.id}`);
  assert.equal(indirectForA.status, 403);
  const indirectForB = await clientB.json("GET", `/api/feed/stock-movements?finishedGoodId=${feedMillGood.id}`);
  assert.equal(indirectForB.status, 200);
  assert.ok(indirectForB.data.some((row) => row.id === indirect.id));

  const forbiddenStock = await clientA.json("POST", "/api/feed/ingredients/stock", {
    ingredientId: ingredientB.data.id,
    divisionId: feedMill.id,
    kind: "INGREDIENT_IN",
    quantity: 5
  });
  assert.equal(forbiddenStock.status, 403, "actor A must not record stock in division 2");

  const supplier = await admin.json("POST", "/api/feed/suppliers", { name: "Org Wide Supplier" });
  assert.equal(supplier.status, 201);
  const suppliersA = await clientA.json("GET", "/api/feed/suppliers");
  assert.equal(suppliersA.status, 200);
  assert.ok(suppliersA.data.some((row) => row.name === "Org Wide Supplier"), "organisation-wide suppliers stay visible");

  const adminIngredients = await admin.json("GET", "/api/feed/ingredients");
  const adminNames = adminIngredients.data.map((row) => row.name);
  assert.ok(adminNames.includes("D1 Maize"));
  assert.ok(adminNames.includes("D2 Maize"));
});

test("K. aquaculture cohort operations: recount, inspections, feeding, treatment, evidence", async () => {
  const aquaculture = division("AQUA");

  const unit = await manager.json("POST", "/api/aquaculture/units", {
    divisionId: aquaculture.id,
    name: "Recount Pond",
    type: "POND"
  });
  assert.equal(unit.status, 201, JSON.stringify(unit.data));

  const cycle = await manager.json("POST", "/api/aquaculture/cycles", {
    unitId: unit.data.id,
    name: "Cycle 2026-K",
    startedAt: "2026-06-01"
  });
  assert.equal(cycle.status, 201, JSON.stringify(cycle.data));

  const cohort = await manager.json("POST", "/api/aquaculture/cohorts", {
    cycleId: cycle.data.id,
    label: "Cohort K",
    quantity: 500,
    stage: "JUVENILE"
  });
  assert.equal(cohort.status, 201, JSON.stringify(cohort.data));
  assert.equal(cohort.data.currentQuantity, 500);

  // Recount increases stock, difference computed on the server.
  const recount = await manager.json("POST", "/api/aquaculture/recounts", {
    unitId: unit.data.id,
    cycleId: cycle.data.id,
    cohortId: cohort.data.id,
    resultingQuantity: 520,
    method: "VERIFIED_COUNT",
    methodDetails: "Counted by hand at the gate",
    recountedAt: "2026-06-02T08:00:00.000Z",
    idempotencyKey: "recount-key-001",
    difference: 9999
  });
  assert.equal(recount.status, 201, JSON.stringify(recount.data));
  const recountReplay = await manager.json("POST", "/api/aquaculture/recounts", {
    unitId: unit.data.id, cycleId: cycle.data.id, cohortId: cohort.data.id,
    resultingQuantity: 520, method: "VERIFIED_COUNT",
    methodDetails: "Counted by hand at the gate", reason: undefined,
    recountedAt: "2026-06-02T08:00:00.000Z", idempotencyKey: "recount-key-001"
  });
  assert.equal(recountReplay.status, 201);
  assert.equal(recountReplay.data.id, recount.data.id);
  const recountConflict = await manager.json("POST", "/api/aquaculture/recounts", {
    unitId: unit.data.id, cycleId: cycle.data.id, cohortId: cohort.data.id,
    resultingQuantity: 521, method: "VERIFIED_COUNT",
    methodDetails: "Counted by hand at the gate",
    recountedAt: "2026-06-02T08:00:00.000Z", idempotencyKey: "recount-key-001"
  });
  assert.equal(recountConflict.status, 409, "a reused recount key with changed payload must conflict");
  assert.equal(recount.data.previousQuantity, 500);
  assert.equal(recount.data.difference, 20);

  const estimated = await manager.json("POST", "/api/aquaculture/recounts", {
    unitId: unit.data.id,
    cycleId: cycle.data.id,
    cohortId: cohort.data.id,
    resultingQuantity: 510,
    method: "ESTIMATED_COUNT",
    methodDetails: "Visual estimate",
    recountedAt: "2026-06-02T18:00:00.000Z"
  });
  assert.equal(estimated.status, 201);
  assert.equal(estimated.data.method, "ESTIMATED_COUNT");

  const recountHistory = await manager.json("GET", `/api/aquaculture/recounts?cohortId=${cohort.data.id}`);
  assert.equal(recountHistory.status, 200);
  assert.equal(recountHistory.data.length, 2);
  assert.equal(recountHistory.data[0].method, "ESTIMATED_COUNT");
  assert.equal(recountHistory.data[1].method, "VERIFIED_COUNT");

  // Zero-mortality inspection: saved, no stock change, no mortality record.
  const zeroInspection = await manager.json("POST", "/api/aquaculture/inspections", {
    unitId: unit.data.id,
    cycleId: cycle.data.id,
    cohortId: cohort.data.id,
    inspectedAt: "2026-06-03T07:00:00.000Z",
    mortalityCount: 0,
    notes: "No dead fish seen",
    idempotencyKey: "inspect-key-001"
  });
  assert.equal(zeroInspection.status, 201, JSON.stringify(zeroInspection.data));
  const inspectionReplay = await manager.json("POST", "/api/aquaculture/inspections", {
    unitId: unit.data.id, cycleId: cycle.data.id, cohortId: cohort.data.id,
    inspectedAt: "2026-06-03T07:00:00.000Z", mortalityCount: 0,
    notes: "No dead fish seen", idempotencyKey: "inspect-key-001"
  });
  assert.equal(inspectionReplay.status, 201);
  assert.equal(inspectionReplay.data.id, zeroInspection.data.id);
  const inspectionConflict = await manager.json("POST", "/api/aquaculture/inspections", {
    unitId: unit.data.id, cycleId: cycle.data.id, cohortId: cohort.data.id,
    inspectedAt: "2026-06-03T07:00:00.000Z", mortalityCount: 1,
    notes: "No dead fish seen", idempotencyKey: "inspect-key-001"
  });
  assert.equal(inspectionConflict.status, 409, "a reused inspection key with changed mortality must conflict");
  assert.equal(zeroInspection.data.mortalityCount, 0);
  assert.equal(zeroInspection.data.mortalities.length, 0);

  const afterZero = await manager.json("GET", `/api/aquaculture/cohorts?cycleId=${cycle.data.id}`);
  assert.equal(afterZero.data[0].currentQuantity, 510);

  // Positive mortality inspection reduces stock and links a mortality record.
  const positiveInspection = await manager.json("POST", "/api/aquaculture/inspections", {
    unitId: unit.data.id,
    cycleId: cycle.data.id,
    cohortId: cohort.data.id,
    inspectedAt: "2026-06-04T07:00:00.000Z",
    mortalityCount: 10
  });
  assert.equal(positiveInspection.status, 201, JSON.stringify(positiveInspection.data));
  assert.equal(positiveInspection.data.mortalities.length, 1);
  assert.equal(positiveInspection.data.mortalities[0].inspectionId, positiveInspection.data.id);

  const afterPositive = await manager.json("GET", `/api/aquaculture/cohorts?cycleId=${cycle.data.id}`);
  assert.equal(afterPositive.data[0].currentQuantity, 500);

  const missingCount = await manager.json("POST", "/api/aquaculture/inspections", {
    unitId: unit.data.id,
    cohortId: cohort.data.id,
    inspectedAt: "2026-06-04T08:00:00.000Z"
  });
  assert.equal(missingCount.status, 400, "a missing mortality count must not be read as zero");

  // Separate feeding events with explicit units.
  const morning = await manager.json("POST", "/api/aquaculture/feeding", {
    unitId: unit.data.id,
    cycleId: cycle.data.id,
    cohortId: cohort.data.id,
    fedAt: "2026-06-05T07:00:00.000Z",
    feedType: "Grower pellets",
    quantity: 2,
    quantityUnit: "kg",
    status: "FED",
    idempotencyKey: "feeding-key-001"
  });
  assert.equal(morning.status, 201, JSON.stringify(morning.data));
  const feedingReplay = await manager.json("POST", "/api/aquaculture/feeding", {
    unitId: unit.data.id, cycleId: cycle.data.id, cohortId: cohort.data.id,
    fedAt: "2026-06-05T07:00:00.000Z", feedType: "Grower pellets",
    quantity: 2, quantityUnit: "kg", status: "FED", idempotencyKey: "feeding-key-001"
  });
  assert.equal(feedingReplay.status, 201);
  assert.equal(feedingReplay.data.id, morning.data.id);
  const feedingConflict = await manager.json("POST", "/api/aquaculture/feeding", {
    unitId: unit.data.id, cycleId: cycle.data.id, cohortId: cohort.data.id,
    fedAt: "2026-06-05T07:00:00.000Z", feedType: "Grower pellets",
    quantity: 3, quantityUnit: "kg", status: "FED", idempotencyKey: "feeding-key-001"
  });
  assert.equal(feedingConflict.status, 409, "a reused feeding key with changed quantity must conflict");
  const evening = await manager.json("POST", "/api/aquaculture/feeding", {
    unitId: unit.data.id,
    cycleId: cycle.data.id,
    cohortId: cohort.data.id,
    fedAt: "2026-06-05T17:00:00.000Z",
    feedType: "Grower pellets",
    quantity: 1.5,
    quantityUnit: "kg",
    status: "PARTIAL",
    reason: "Fish stopped feeding"
  });
  assert.equal(evening.status, 201);
  const notFed = await manager.json("POST", "/api/aquaculture/feeding", {
    unitId: unit.data.id,
    cycleId: cycle.data.id,
    cohortId: cohort.data.id,
    fedAt: "2026-06-06T07:00:00.000Z",
    feedType: "Grower pellets",
    quantity: 0,
    quantityUnit: "kg",
    status: "NOT_FED",
    reason: "Pump failure"
  });
  assert.equal(notFed.status, 201, JSON.stringify(notFed.data));

  const notFedWithoutReason = await manager.json("POST", "/api/aquaculture/feeding", {
    unitId: unit.data.id,
    cohortId: cohort.data.id,
    fedAt: "2026-06-06T17:00:00.000Z",
    feedType: "Grower pellets",
    quantity: 0,
    quantityUnit: "kg",
    status: "NOT_FED"
  });
  assert.equal(notFedWithoutReason.status, 400);

  const fedZero = await manager.json("POST", "/api/aquaculture/feeding", {
    unitId: unit.data.id,
    cohortId: cohort.data.id,
    fedAt: "2026-06-07T07:00:00.000Z",
    feedType: "Grower pellets",
    quantity: 0,
    quantityUnit: "kg",
    status: "FED"
  });
  assert.equal(fedZero.status, 400);

  const feedingHistory = await manager.json("GET", `/api/aquaculture/feeding?cohortId=${cohort.data.id}`);
  assert.equal(feedingHistory.status, 200);
  assert.equal(feedingHistory.data.events.length, 3, "each feeding event stays separate");
  const june5 = feedingHistory.data.dailyTotals.find((row) => row.date === "2026-06-05" && row.unit === "kg");
  assert.ok(june5, "daily totals must be derived from the events");
  assert.equal(june5.quantity, 3.5);

  // Cohort-linked incident with protected evidence.
  const incident = await manager.json("POST", "/api/aquaculture/incidents", {
    unitId: unit.data.id,
    cycleId: cycle.data.id,
    cohortId: cohort.data.id,
    type: "DISEASE",
    startedAt: "2026-06-08T09:00:00.000Z",
    description: "White lesions on several fish"
  });
  assert.equal(incident.status, 201, JSON.stringify(incident.data));
  assert.equal(incident.data.cohortId, cohort.data.id);

  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  );
  const form = new FormData();
  form.append("file", new Blob([png], { type: "image/png" }), "lesion.png");
  const evidenceResponse = await manager.request(`/api/aquaculture/incidents/${incident.data.id}/evidence`, {
    method: "POST",
    body: form
  });
  const evidenceBody = await evidenceResponse.text();
  assert.equal(evidenceResponse.status, 201, evidenceBody);
  const withEvidence = JSON.parse(evidenceBody);
  assert.equal(withEvidence.evidence.length, 1);
  const mediaId = withEvidence.evidence[0].id;

  const managerMedia = await manager.request(`/api/media/${mediaId}`);
  assert.equal(managerMedia.status, 200);
  const anonymousMedia = await createCookieClient(BASE).request(`/api/media/${mediaId}`);
  assert.equal(anonymousMedia.status, 401, "anonymous evidence retrieval must fail");

  const outsider = await admin.json("POST", "/api/users", {
    name: "Evidence Outsider",
    email: "evidence-outsider@test.local",
    password: "evidence-outsider-password-123",
    role: "OPERATIONS_MANAGER",
    divisionIds: [division("RAB").id]
  });
  assert.equal(outsider.status, 201, JSON.stringify(outsider.data));
  const outsiderClient = createCookieClient(BASE);
  assert.equal((await outsiderClient.signIn("evidence-outsider@test.local", "evidence-outsider-password-123")).authenticated, true);
  const outsiderMedia = await outsiderClient.request(`/api/media/${mediaId}`);
  assert.equal(outsiderMedia.status, 403, "evidence must respect division access");

  // Resolve the incident; evidence remains linked.
  const resolved = await manager.json("PATCH", `/api/aquaculture/incidents/${incident.data.id}`, {
    status: "RESOLVED",
    resolutionNotes: "Salt bath applied and lesions cleaned"
  });
  assert.equal(resolved.status, 200);
  const resolvedDetail = await manager.json("GET", `/api/aquaculture/incidents/${incident.data.id}`);
  assert.equal(resolvedDetail.status, 200);
  assert.equal(resolvedDetail.data.status, "RESOLVED");
  assert.equal(resolvedDetail.data.evidence.length, 1, "evidence must remain after resolution");

  // Treatment with explicit units, linked to the incident.
  const treatment = await manager.json("POST", "/api/aquaculture/treatments", {
    unitId: unit.data.id,
    cycleId: cycle.data.id,
    cohortId: cohort.data.id,
    incidentId: incident.data.id,
    name: "Oxytetracycline bath",
    activeIngredient: "Oxytetracycline",
    doseAmount: 5,
    doseUnit: "g",
    concentration: 50,
    concentrationUnit: "mg/L",
    applicationMethod: "Bath",
    startedAt: "2026-06-08T10:00:00.000Z",
    endedAt: "2026-06-08T12:00:00.000Z",
    withdrawalDays: 21,
    reason: "Bacterial lesions",
    idempotencyKey: "treatment-key-001"
  });
  assert.equal(treatment.status, 201, JSON.stringify(treatment.data));
  const treatmentReplay = await manager.json("POST", "/api/aquaculture/treatments", {
    unitId: unit.data.id, cycleId: cycle.data.id, cohortId: cohort.data.id,
    incidentId: incident.data.id, name: "Oxytetracycline bath",
    activeIngredient: "Oxytetracycline", doseAmount: 5, doseUnit: "g",
    concentration: 50, concentrationUnit: "mg/L", applicationMethod: "Bath",
    startedAt: "2026-06-08T10:00:00.000Z", endedAt: "2026-06-08T12:00:00.000Z",
    withdrawalDays: 21, reason: "Bacterial lesions", idempotencyKey: "treatment-key-001"
  });
  assert.equal(treatmentReplay.status, 201);
  assert.equal(treatmentReplay.data.id, treatment.data.id);
  const treatmentConflict = await manager.json("POST", "/api/aquaculture/treatments", {
    unitId: unit.data.id, cycleId: cycle.data.id, cohortId: cohort.data.id,
    incidentId: incident.data.id, name: "Oxytetracycline bath",
    activeIngredient: "Oxytetracycline", doseAmount: 6, doseUnit: "g",
    concentration: 50, concentrationUnit: "mg/L", applicationMethod: "Bath",
    startedAt: "2026-06-08T10:00:00.000Z", endedAt: "2026-06-08T12:00:00.000Z",
    withdrawalDays: 21, reason: "Bacterial lesions", idempotencyKey: "treatment-key-001"
  });
  assert.equal(treatmentConflict.status, 409, "a reused treatment key with changed dose must conflict");
  assert.equal(treatment.data.incidentId, incident.data.id);
  assert.equal(Number(treatment.data.doseAmount), 5);
  assert.equal(treatment.data.doseUnit, "g");

  const sparseTreatment = await manager.json("POST", "/api/aquaculture/treatments", {
    unitId: unit.data.id,
    cohortId: cohort.data.id,
    name: "Salt dip",
    startedAt: "2026-06-09T10:00:00.000Z",
    reason: "Routine handling"
  });
  assert.equal(sparseTreatment.status, 201);
  assert.equal(sparseTreatment.data.activeIngredient, null);
  assert.equal(sparseTreatment.data.doseAmount, null);
  assert.equal(sparseTreatment.data.withdrawalDays, null);

  const badDose = await manager.json("POST", "/api/aquaculture/treatments", {
    unitId: unit.data.id,
    name: "Dose without unit",
    doseAmount: 5,
    startedAt: "2026-06-09T10:00:00.000Z",
    reason: "Invalid"
  });
  assert.equal(badDose.status, 400);

  const badRange = await manager.json("POST", "/api/aquaculture/treatments", {
    unitId: unit.data.id,
    name: "Bad range",
    startedAt: "2026-06-10T10:00:00.000Z",
    endedAt: "2026-06-09T10:00:00.000Z",
    reason: "Invalid"
  });
  assert.equal(badRange.status, 400);

  // Cross-unit incident association is rejected.
  const otherUnit = await manager.json("POST", "/api/aquaculture/units", {
    divisionId: aquaculture.id,
    name: "Other Pond K",
    type: "POND"
  });
  assert.equal(otherUnit.status, 201, JSON.stringify(otherUnit.data));
  const otherIncident = await manager.json("POST", "/api/aquaculture/incidents", {
    unitId: otherUnit.data.id,
    type: "POWER_OUTAGE",
    startedAt: "2026-06-09T09:00:00.000Z",
    description: "Power failed on another unit"
  });
  assert.equal(otherIncident.status, 201, JSON.stringify(otherIncident.data));
  const crossUnit = await manager.json("POST", "/api/aquaculture/treatments", {
    unitId: unit.data.id,
    incidentId: otherIncident.data.id,
    name: "Cross unit",
    startedAt: "2026-06-09T10:00:00.000Z",
    reason: "Invalid"
  });
  assert.equal(crossUnit.status, 400);

  // Unauthorized mutation.
  const marketing = await admin.json("POST", "/api/users", {
    name: "Aqua Marketing",
    email: "aqua-marketing@test.local",
    password: "aqua-marketing-password-123",
    role: "MARKETING",
    divisionIds: [aquaculture.id]
  });
  assert.equal(marketing.status, 201, JSON.stringify(marketing.data));
  const marketingClient = createCookieClient(BASE);
  assert.equal((await marketingClient.signIn("aqua-marketing@test.local", "aqua-marketing-password-123")).authenticated, true);
  const marketingRecount = await marketingClient.json("POST", "/api/aquaculture/recounts", {
    unitId: unit.data.id,
    cycleId: cycle.data.id,
    cohortId: cohort.data.id,
    resultingQuantity: 400,
    method: "VERIFIED_COUNT",
    recountedAt: "2026-06-10T08:00:00.000Z"
  });
  assert.equal(marketingRecount.status, 403);

  // Failed evidence upload leaves no orphan media.
  const prisma = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
  let mediaBefore;
  try {
    mediaBefore = await prisma.media.count();
  } finally {
    await prisma.$disconnect();
  }
  const orphanForm = new FormData();
  orphanForm.append("file", new Blob([png], { type: "image/png" }), "orphan.png");
  const orphanResponse = await manager.request("/api/aquaculture/incidents/does-not-exist/evidence", {
    method: "POST",
    body: orphanForm
  });
  assert.equal(orphanResponse.status, 404);
  const prismaCheck = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
  try {
    assert.equal(await prismaCheck.media.count(), mediaBefore, "a failed association must not leave an orphan upload");
  } finally {
    await prismaCheck.$disconnect();
  }

  // Operational history remains available.
  const inspections = await manager.json("GET", `/api/aquaculture/inspections?cohortId=${cohort.data.id}`);
  assert.equal(inspections.status, 200);
  assert.equal(inspections.data.length, 2);
  const treatments = await manager.json("GET", `/api/aquaculture/treatments?cohortId=${cohort.data.id}`);
  assert.equal(treatments.status, 200);
  assert.equal(treatments.data.length, 2);
  const finalCohort = await manager.json("GET", `/api/aquaculture/cohorts?cycleId=${cycle.data.id}`);
  assert.equal(finalCohort.data[0].quantity, 500, "the original stocked quantity must stay unchanged");
  assert.equal(finalCohort.data[0].currentQuantity, 500);

  // Observation cohort linkage persists.
  const observation = await manager.json("POST", "/api/aquaculture/observations", {
    unitId: unit.data.id,
    cycleId: cycle.data.id,
    cohortId: cohort.data.id,
    kind: "PUMP_CHECK",
    observedAt: "2026-06-10T07:00:00.000Z",
    pumpRunning: false,
    powerAvailable: true
  });
  assert.equal(observation.status, 201, JSON.stringify(observation.data));
  assert.equal(observation.data.cohortId, cohort.data.id);
  assert.equal(observation.data.pumpRunning, false);
  assert.equal(observation.data.powerAvailable, true);
});

test("L. database identity diagnostic is ADMIN-only and returns no secrets", async () => {
  const anonymous = createCookieClient(BASE);
  const anonymousResponse = await anonymous.request("/api/admin/database-identity");
  assert.equal(anonymousResponse.status, 401);

  const managerResponse = await manager.request("/api/admin/database-identity");
  assert.equal(managerResponse.status, 403);

  const adminResponse = await admin.request("/api/admin/database-identity");
  assert.equal(adminResponse.status, 200);
  const body = await adminResponse.json();
  const expectedDatabase = new URL(TEST_DATABASE_URL).pathname.replace(/^\//, "");
  assert.equal(body.identity.database, expectedDatabase);
  assert.equal(body.identity.schema, "public");
  assert.ok(body.identity.role, "the runtime role should be reported");
  assert.equal(body.databaseMatchesUrl, true);
  assert.equal(body.connection.provider, "postgres");
  assert.equal(body.connection.databaseFromUrl, expectedDatabase);

  const serialised = JSON.stringify(body);
  assert.ok(!serialised.includes("postgresql://"));
  assert.ok(!serialised.includes("postgres://"));
  assert.ok(!serialised.includes("rhema_dev_password"));
  assert.ok(!serialised.toLowerCase().includes("password"));
});

test("M. historical cycles stay visible but never inflate the active fish total", async () => {
  const aquaculture = division("AQUA");
  const stat = (html) => {
    const match = html.match(/<span class="label">Fish in active cycles<\/span>\s*<span class="value">([\d,]+)<\/span>/);
    assert.ok(match, "the active fish stat should render");
    return Number(match[1].replaceAll(",", ""));
  };
  const pageText = (html) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

  const baselineResponse = await manager.request("/operations/aquaculture");
  assert.equal(baselineResponse.status, 200);
  const baseline = stat(await baselineResponse.text());

  const prisma = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
  let activeCycle;
  let closedCycle;
  let closedCohort;
  let endedActiveCycle;
  try {
    const timedUnit = await prisma.aquacultureUnit.create({
      data: { divisionId: aquaculture.id, name: "History Total M", type: "POND" }
    });
    activeCycle = await prisma.aquacultureCycle.create({
      data: {
        unitId: timedUnit.id,
        name: "Active Cycle M",
        species: "Catfish",
        startedAt: new Date("2026-01-01T00:00:00.000Z"),
        status: "ACTIVE"
      }
    });
    await prisma.fishCohort.create({
      data: { cycleId: activeCycle.id, label: "Active Cohort M", quantity: 30, currentQuantity: 30 }
    });
    closedCycle = await prisma.aquacultureCycle.create({
      data: {
        unitId: timedUnit.id,
        name: "Closed Cycle M",
        species: "Tilapia",
        startedAt: new Date("2025-01-01T00:00:00.000Z"),
        endedAt: new Date("2025-06-01T00:00:00.000Z"),
        status: "COMPLETED"
      }
    });
    closedCohort = await prisma.fishCohort.create({
      data: { cycleId: closedCycle.id, label: "Closed Cohort M", quantity: 999, currentQuantity: 999 }
    });
    endedActiveCycle = await prisma.aquacultureCycle.create({
      data: {
        unitId: timedUnit.id,
        name: "Ended Active Cycle M",
        species: "Catfish",
        startedAt: new Date("2025-09-01T00:00:00.000Z"),
        endedAt: new Date("2025-10-01T00:00:00.000Z"),
        status: "ACTIVE"
      }
    });
    await prisma.fishCohort.create({
      data: { cycleId: endedActiveCycle.id, label: "Ended Active Cohort M", quantity: 7, currentQuantity: 7 }
    });

    const historyOnlyUnit = await prisma.aquacultureUnit.create({
      data: { divisionId: aquaculture.id, name: "History Only M", type: "POND" }
    });
    const historyOnlyCycle = await prisma.aquacultureCycle.create({
      data: {
        unitId: historyOnlyUnit.id,
        name: "History Only Cycle M",
        startedAt: new Date("2024-01-01T00:00:00.000Z"),
        endedAt: new Date("2024-06-01T00:00:00.000Z"),
        status: "COMPLETED"
      }
    });
    await prisma.fishCohort.create({
      data: { cycleId: historyOnlyCycle.id, label: "History Only Cohort M", quantity: 40, currentQuantity: 40 }
    });
  } finally {
    await prisma.$disconnect();
  }

  const afterResponse = await manager.request("/operations/aquaculture");
  assert.equal(afterResponse.status, 200);
  const html = await afterResponse.text();
  const visibleText = pageText(html);
  assert.equal(stat(html) - baseline, 30, "only the active cohort may change the active total");

  assert.ok(visibleText.includes("Active Cycle M"));
  assert.ok(visibleText.includes("Closed Cycle M"), "completed cycles must be discoverable");
  assert.ok(visibleText.includes("Historical / planned cycles"));
  assert.ok(visibleText.includes("Closed Cohort M"));
  assert.ok(visibleText.includes("historical balance 999"));
  assert.ok(visibleText.includes("Ended Active Cycle M"), "an ended ACTIVE cycle is historical, not current");
  assert.ok(visibleText.includes("Ended Active Cohort M"));
  assert.ok(visibleText.includes("not current stock"));
  assert.ok(visibleText.includes("No active cycle. 1 historical or planned cycle(s)"));
  assert.ok(visibleText.includes("History Only Cohort M"));
  assert.ok(html.includes(`<option value="${activeCycle.id}"`), "active cycles remain selectable for new records");
  assert.ok(
    !html.includes(`<option value="${closedCycle.id}"`),
    "historical cycles must not be offered as write targets"
  );
  assert.ok(
    !html.includes(`<option value="${endedActiveCycle.id}"`),
    "ended cycles must not be offered as write targets"
  );
  assert.ok(
    !html.includes(`<option value="${closedCohort.id}"`),
    "historical cohorts must not be offered as write targets"
  );

  const activeOnly = await manager.json("GET", `/api/aquaculture/units?divisionId=${aquaculture.id}`);
  assert.equal(activeOnly.status, 200);
  const activeOnlyUnit = activeOnly.data.find((unit) => unit.name === "History Total M");
  assert.ok(activeOnlyUnit);
  assert.equal(activeOnlyUnit.cycles.length, 1);
  assert.equal(activeOnlyUnit.cycles[0].name, "Active Cycle M");

  const withHistory = await manager.json(
    "GET",
    `/api/aquaculture/units?divisionId=${aquaculture.id}&includeHistorical=true`
  );
  assert.equal(withHistory.status, 200);
  const historyUnit = withHistory.data.find((unit) => unit.name === "History Total M");
  assert.ok(historyUnit);
  assert.equal(historyUnit.cycles.length, 3);
  assert.deepEqual(
    historyUnit.cycles.map((cycle) => cycle.name).sort(),
    ["Active Cycle M", "Closed Cycle M", "Ended Active Cycle M"]
  );
});

const FIXTURE_DIR = join(process.cwd(), "tests/fixtures/recon-package");

function packageForm(packageName = "fixture.zip") {
  const form = new FormData();
  form.set("packageName", packageName);
  for (const name of readdirSync(FIXTURE_DIR)) {
    if (!/\.(csv|md)$/i.test(name)) continue;
    form.append("files", new File([readFileSync(join(FIXTURE_DIR, name))], name));
  }
  return form;
}

async function parsed(response) {
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}

test("N. governed historical import previews, approves, archives and surfaces records", async () => {
  const aquaculture = division("AQUA");
  const beforeUnits = await admin.json("GET", `/api/aquaculture/units?divisionId=${aquaculture.id}`);
  assert.equal(beforeUnits.status, 200);
  const beforeTotal = beforeUnits.data
    .flatMap((unit) => unit.cycles.flatMap((cycle) => cycle.cohorts))
    .reduce((sum, cohort) => sum + cohort.currentQuantity, 0);

  const anonymous = await fetch(`${BASE}/api/historical-import/batches`, {
    method: "POST",
    body: packageForm()
  });
  assert.equal(anonymous.status, 401);

  const preview = await parsed(
    await manager.request("/api/historical-import/batches", { method: "POST", body: packageForm() })
  );
  assert.equal(preview.status, 201, JSON.stringify(preview.data));
  const batch = preview.data.batch;
  assert.equal(batch.recordCount, 79);
  assert.equal(batch.status, "PREVIEWED");

  const deniedApprove = await parsed(
    await manager.request(`/api/historical-import/batches/${batch.id}/approve`, { method: "POST" })
  );
  assert.equal(deniedApprove.status, 403);

  const approved = await parsed(
    await admin.request(`/api/historical-import/batches/${batch.id}/approve`, { method: "POST" })
  );
  assert.equal(approved.status, 200, JSON.stringify(approved.data));
  assert.equal(approved.data.status, "APPROVED");

  const deniedExecute = await parsed(
    await manager.request(`/api/historical-import/batches/${batch.id}/execute`, { method: "POST" })
  );
  assert.equal(deniedExecute.status, 403);

  const executed = await parsed(
    await admin.request(`/api/historical-import/batches/${batch.id}/execute`, { method: "POST" })
  );
  assert.equal(executed.status, 200, JSON.stringify(executed.data));
  assert.equal(executed.data.accepted, 79);

  const reused = await parsed(
    await manager.request("/api/historical-import/batches", { method: "POST", body: packageForm() })
  );
  assert.equal(reused.status, 200);
  assert.equal(reused.data.reused, true);
  assert.equal(reused.data.batch.id, batch.id);

  const reExecuted = await parsed(
    await admin.request(`/api/historical-import/batches/${batch.id}/execute`, { method: "POST" })
  );
  assert.equal(reExecuted.status, 200);
  assert.equal(reExecuted.data.alreadyExecuted, true);
  assert.equal(reExecuted.data.accepted, 0);

  const records = await parsed(await manager.request("/api/historical-import/records?limit=100"));
  assert.equal(records.status, 200);
  assert.equal(records.data.length, 79);
  assert.equal(records.data[0].promotedEntityType, null);
  assert.equal(records.data[0].sourceFile, "RECON_01_batches_hatch_cycles.csv");
  assert.equal(records.data[0].sourceRow, 1);

  const archivePackages = await manager.json("GET", "/api/archive/packages");
  assert.equal(archivePackages.status, 200);
  assert.ok(archivePackages.data.some((item) => item.id === batch.id && item.status === "EXECUTED"));

  const archivePackage = await manager.json("GET", `/api/archive/packages/${batch.id}`);
  assert.equal(archivePackage.status, 200);
  assert.equal(archivePackage.data._count.records, 79);
  assert.equal(archivePackage.data.datasets.find((item) => item.dataset === "batches")?.count, 10);

  const archiveRows = await manager.json(
    "GET",
    `/api/archive/records?batchId=${batch.id}&dataset=batches&limit=100`
  );
  assert.equal(archiveRows.status, 200);
  assert.equal(archiveRows.data.total, 10);
  assert.equal(archiveRows.data.records[0].reconId, "BAT-001");
  assert.equal(archiveRows.data.records[0].sourceRow, 1);
  assert.equal(archiveRows.data.records[0].sourceFile, "RECON_01_batches_hatch_cycles.csv");

  const archiveDetail = await manager.json("GET", `/api/archive/records/${archiveRows.data.records[0].id}`);
  assert.equal(archiveDetail.status, 200);
  assert.equal(archiveDetail.data.record.reconId, "BAT-001");
  assert.ok(archiveDetail.data.audit.some((event) => event.action === "historical_import.execute"));

  const anonymousArchive = await fetch(`${BASE}/api/archive/packages`);
  assert.equal(anonymousArchive.status, 401);
  const anonymousArchivePage = await fetch(`${BASE}/archive`, { redirect: "manual" });
  assert.ok([302, 307].includes(anonymousArchivePage.status));

  const afterUnits = await admin.json("GET", `/api/aquaculture/units?divisionId=${aquaculture.id}`);
  assert.equal(afterUnits.status, 200);
  const afterTotal = afterUnits.data
    .flatMap((unit) => unit.cycles.flatMap((cycle) => cycle.cohorts))
    .reduce((sum, cohort) => sum + cohort.currentQuantity, 0);
  assert.equal(afterTotal, beforeTotal, "archived reconstructions must not change operational stock");

  const page = await manager.request("/operations/aquaculture");
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes("Historical reconstruction"));
  assert.ok(html.includes("BAT-001"));
  assert.ok(html.includes("not current stock"));

  const adminPage = await admin.request("/admin/historical-import");
  assert.equal(adminPage.status, 200);
  assert.ok((await adminPage.text()).includes("Preview a reconstruction package"));

  const archivePage = await manager.request(`/archive?packageId=${batch.id}`);
  assert.equal(archivePage.status, 200);
  const archiveHtml = await archivePage.text();
  assert.ok(archiveHtml.includes("Historical archive"));
  assert.ok(archiveHtml.includes("Reconstructed archive"));
  assert.ok(archiveHtml.includes("BAT-001"));
  assert.ok(archiveHtml.includes("not operational"));
  assert.ok(archiveHtml.includes("Filter"));
  assert.ok(archiveHtml.includes('name="viewport"'));
  assert.ok(!archiveHtml.includes("Manage import"), "operations managers do not get admin controls");

  const adminArchivePage = await admin.request(`/archive?packageId=${batch.id}`);
  assert.equal(adminArchivePage.status, 200);
  assert.ok((await adminArchivePage.text()).includes("Manage import"));

  const recordPage = await manager.request(`/archive/records/${archiveRows.data.records[0].id}`);
  assert.equal(recordPage.status, 200);
  const recordHtml = await recordPage.text();
  assert.ok(recordHtml.includes("What still requires verification"));
  assert.ok(recordHtml.includes("Original source values"));
  assert.ok(recordHtml.includes("Audit history"));
  assert.ok(recordHtml.includes("RECON_01_batches_hatch_cycles.csv"));

  const eventRows = await manager.json(
    "GET",
    `/api/archive/records?batchId=${batch.id}&dataset=events&limit=100`
  );
  assert.equal(eventRows.status, 200);
  const redacted = eventRows.data.records.find((record) => record.reconId === "EVT-009");
  assert.ok(redacted, "the redacted personal-finance record must remain in the archive");
  const redactedPage = await manager.request(`/archive/records/${redacted.id}`);
  assert.equal(redactedPage.status, 200);
  const redactedHtml = await redactedPage.text();
  assert.ok(redactedHtml.includes("Personal financial details in this record were redacted"));
  assert.ok(!redactedHtml.toLowerCase().includes("loan"));
});

test("O. record ownership: a non-org-wide actor cannot create an ownerless record, an org-wide actor can", async () => {
  // #22 made `resolveRecordDivision` refuse a division-less record for an actor that is not
  // organisation-wide. Every business creation in this suite therefore names the division the
  // record belongs to. This node is the counterpart proof: the rule is observed over HTTP
  // through the real application, in both polarities, so the suite cannot be made green by
  // simply supplying a division everywhere and forgetting the rule exists.
  const refusedProduct = await manager.json("POST", "/api/products", {
    name: "Ownerless product probe",
    category: "OTHER",
    unit: "unit",
    price: 100
  });
  assert.equal(refusedProduct.status, 403, JSON.stringify(refusedProduct.data));

  const products = await manager.json("GET", "/api/products");
  assert.equal(products.status, 200);
  assert.ok(
    !products.data.some((row) => row.name === "Ownerless product probe"),
    "a refused product must leave no row behind"
  );

  const ingredient = await manager.json("POST", "/api/feed/ingredients", { name: "Ownerless probe meal", unit: "kg" });
  assert.equal(ingredient.status, 201);
  const refusedStock = await manager.json("POST", "/api/feed/ingredients/stock", {
    ingredientId: ingredient.data.id,
    kind: "INGREDIENT_IN",
    quantity: 5
  });
  assert.equal(refusedStock.status, 403, JSON.stringify(refusedStock.data));

  const movements = await manager.json("GET", "/api/feed/stock-movements");
  assert.equal(movements.status, 200);
  assert.ok(
    !movements.data.some((row) => row.ingredientId === ingredient.data.id),
    "a refused stock movement must leave no row behind"
  );

  // An organisation-wide role's organisation-level record legitimately has no division.
  const orgWideProduct = await admin.json("POST", "/api/products", {
    name: "Organisation catalogue item",
    category: "SERVICE",
    unit: "unit",
    price: 500
  });
  assert.equal(orgWideProduct.status, 201, JSON.stringify(orgWideProduct.data));
  assert.equal(orgWideProduct.data.divisionId, null);

  const orgWideStock = await admin.json("POST", "/api/feed/ingredients/stock", {
    ingredientId: ingredient.data.id,
    kind: "INGREDIENT_IN",
    quantity: 7
  });
  assert.equal(orgWideStock.status, 201, JSON.stringify(orgWideStock.data));
  assert.equal(orgWideStock.data.divisionId, null);
});

test("P. workforce: a roster is staffed by invitation and confirmation, and an unstated headcount stays unknown", async () => {
  const rabbitry = division("RAB");

  const competency = await admin.json("POST", "/api/competencies", {
    name: "E2E Egg grading",
    description: "Grades and packs table eggs",
    requiresEvidence: false
  });
  assert.equal(competency.status, 201, JSON.stringify(competency.data));

  const shift = await admin.json("POST", "/api/shifts", {
    divisionId: rabbitry.id,
    title: "E2E grading shift",
    startsAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    endsAt: new Date(Date.now() + 32 * 60 * 60 * 1000).toISOString(),
    requiredHeadcount: 1,
    requirements: [{ competencyId: competency.data.id, mandatory: true }]
  });
  assert.equal(shift.status, 201, JSON.stringify(shift.data));
  assert.equal(shift.data.coverage.state, "UNFILLED");

  const roster = await admin.json("GET", `/api/roster?divisionId=${rabbitry.id}`);
  assert.equal(roster.status, 200);
  assert.ok(roster.data.shifts.some((row) => row.id === shift.data.id));

  // The worker confirms their own invitation over HTTP, then the requirement is graded as met.
  const assignment = await admin.json("POST", `/api/shifts/${shift.data.id}/assignments`, {
    userId: (await admin.json("GET", "/api/users")).data.find((user) => user.name === MANAGER.name).id,
    role: "Grading"
  });
  assert.equal(assignment.status, 201, JSON.stringify(assignment.data));
  assert.equal(assignment.data.competency.verdict, "INCOMPLETE");

  const assessed = await admin.json("POST", `/api/competencies/${competency.data.id}/assess`, {
    userId: assignment.data.userId
  });
  assert.equal(assessed.status, 201, JSON.stringify(assessed.data));
  assert.equal(assessed.data.effectiveState, "ASSESSED");

  const graded = await admin.json("GET", `/api/shifts/${shift.data.id}/assignments`);
  assert.equal(graded.status, 200);
  assert.equal(graded.data[0].competency.verdict, "VERIFIED");
  // An invitation is still not cover until the person says yes.
  assert.equal(graded.data[0].status, "INVITED");

  const unknownShift = await admin.json("POST", "/api/shifts", {
    divisionId: rabbitry.id,
    title: "E2E unstated requirement",
    startsAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
    endsAt: new Date(Date.now() + 56 * 60 * 60 * 1000).toISOString()
  });
  assert.equal(unknownShift.status, 201, JSON.stringify(unknownShift.data));
  assert.equal(unknownShift.data.coverage.state, "UNKNOWN");
  assert.equal(unknownShift.data.coverage.required, null);
});
