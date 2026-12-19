import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { ADMIN, TEST_DATABASE_URL, createCookieClient, prepareDatabase, startApp, waitForApp } from "./harness.mjs";

const PORT = Number(process.env.RELATIONSHIP_TEST_PORT || 3212);
const BASE = `http://127.0.0.1:${PORT}`;

let app;
let db;
let admin;
let divisionManager;
let org;
let rab;
let aqua;
let divisionManagerUser;
let productB;
let finishedGoodA;
let finishedGoodB;
let movementA;
let animalB;
let animalA;
let litterB;
let orderA;
let reportA;
let aquaLocation;
let customer;

before(async () => {
  prepareDatabase();
  db = new PrismaClient({ datasources: { db: { url: TEST_DATABASE_URL } } });
  app = startApp({ port: PORT });
  await waitForApp(BASE);

  admin = createCookieClient(BASE);
  const adminSignIn = await admin.signIn(ADMIN.email, ADMIN.password);
  assert.equal(adminSignIn.authenticated, true, `admin sign-in failed: ${app.getOutput().slice(-800)}`);

  org = await db.organisation.findFirstOrThrow();
  const divisions = await db.division.findMany({ where: { orgId: org.id } });
  rab = divisions.find((division) => division.code === "RAB");
  aqua = divisions.find((division) => division.code === "AQUA");
  assert.ok(rab && aqua, "seed divisions missing");
  aquaLocation = await db.location.findFirstOrThrow({ where: { divisionId: aqua.id } });

  const created = await admin.json("POST", "/api/users", {
    name: "Division A Manager",
    email: "division-a@test.local",
    password: "division-a-password-123",
    role: "OPERATIONS_MANAGER",
    divisionIds: [rab.id]
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  divisionManagerUser = await db.user.findUniqueOrThrow({ where: { email: "division-a@test.local" } });
  divisionManager = createCookieClient(BASE);
  const managerSignIn = await divisionManager.signIn("division-a@test.local", "division-a-password-123");
  assert.equal(managerSignIn.authenticated, true, "division manager sign-in failed");

  customer = await db.customer.create({ data: { orgId: org.id, name: "Legacy Customer" } });
  productB = await db.product.create({
    data: { orgId: org.id, divisionId: aqua.id, name: "Secret Product B", price: 100 }
  });
  finishedGoodA = await db.finishedGood.create({
    data: { orgId: org.id, divisionId: rab.id, name: "Legacy Good A", unit: "kg", productId: productB.id }
  });
  finishedGoodB = await db.finishedGood.create({
    data: { orgId: org.id, divisionId: aqua.id, name: "Legacy Good B", unit: "kg" }
  });
  movementA = await db.stockMovement.create({
    data: {
      orgId: org.id,
      kind: "FINISHED_IN",
      finishedGoodId: finishedGoodB.id,
      divisionId: rab.id,
      quantity: 5,
      unit: "kg",
      recordedById: divisionManagerUser.id
    }
  });
  animalB = await db.animal.create({
    data: { divisionId: aqua.id, species: "DOG", tag: "AQUA-LEGACY-1", status: "AVAILABLE" }
  });
  litterB = await db.litter.create({
    data: { divisionId: aqua.id, bornAt: new Date(), totalBorn: 1, bornAlive: 1 }
  });
  animalA = await db.animal.create({
    data: {
      divisionId: rab.id,
      locationId: aquaLocation.id,
      species: "DOG",
      tag: "RAB-LEGACY-1",
      status: "AVAILABLE",
      sireId: animalB.id,
      litterId: litterB.id
    }
  });
  orderA = await db.order.create({
    data: {
      orderNumber: "ORD-LEGACY-A",
      customerId: customer.id,
      divisionId: rab.id,
      createdById: divisionManagerUser.id
    }
  });
  await db.orderItem.create({
    data: {
      orderId: orderA.id,
      animalId: animalB.id,
      description: "Legacy animal line",
      quantity: 1,
      unitPrice: 1,
      lineTotal: 1
    }
  });
  await db.orderItem.create({
    data: {
      orderId: orderA.id,
      productId: productB.id,
      description: "Legacy product line",
      quantity: 1,
      unitPrice: 1,
      lineTotal: 1
    }
  });
  reportA = await db.dailyReport.create({
    data: {
      divisionId: rab.id,
      locationId: aquaLocation.id,
      authorId: divisionManagerUser.id,
      reportDate: new Date(),
      notes: "Legacy report"
    }
  });
});

after(async () => {
  app?.stop();
  await db?.$disconnect();
});

test("listFinishedGoods hides a foreign product and its identifier", async () => {
  const response = await divisionManager.json("GET", "/api/feed/finished-goods");
  assert.equal(response.status, 200, JSON.stringify(response.data));
  const good = response.data.find((row) => row.id === finishedGoodA.id);
  assert.ok(good, "finished good missing from the list");
  assert.equal(good.product, null);
  assert.equal(good.productId, null);
  assert.doesNotMatch(JSON.stringify(good), /Secret Product B/);
});

test("getOrder hides a foreign animal and its identifier", async () => {
  const response = await divisionManager.json("GET", `/api/orders/${orderA.id}`);
  assert.equal(response.status, 200, JSON.stringify(response.data));
  const animalItem = response.data.items.find((item) => item.description === "Legacy animal line");
  assert.ok(animalItem, "animal order line missing");
  assert.equal(animalItem.animal, null);
  assert.equal(animalItem.animalId, null);
  const productItem = response.data.items.find((item) => item.description === "Legacy product line");
  assert.ok(productItem, "product order line missing");
  assert.equal(productItem.product, null);
  assert.equal(productItem.productId, null);
  assert.doesNotMatch(JSON.stringify(response.data), /AQUA-LEGACY-1|Secret Product B/);
});

test("listOrders hides a foreign animal identifier", async () => {
  const response = await divisionManager.json("GET", "/api/orders");
  assert.equal(response.status, 200, JSON.stringify(response.data));
  const order = response.data.find((row) => row.id === orderA.id);
  assert.ok(order, "order missing from the list");
  assert.equal(order.items.find((item) => item.description === "Legacy animal line")?.animalId, null);
  assert.equal(order.items.find((item) => item.description === "Legacy product line")?.productId, null);
  assert.doesNotMatch(JSON.stringify(order), /AQUA-LEGACY-1/);
});

test("listStockMovements hides a foreign finished good and its identifier", async () => {
  const response = await divisionManager.json("GET", "/api/feed/stock-movements");
  assert.equal(response.status, 200, JSON.stringify(response.data));
  const movement = response.data.find((row) => row.id === movementA.id);
  assert.ok(movement, "stock movement missing from the list");
  assert.equal(movement.finishedGood, null);
  assert.equal(movement.finishedGoodId, null);
  assert.doesNotMatch(JSON.stringify(movement), /Legacy Good B/);
});

test("listDailyReports hides a foreign location and its identifier", async () => {
  const response = await divisionManager.json("GET", "/api/daily-reports");
  assert.equal(response.status, 200, JSON.stringify(response.data));
  const report = response.data.find((row) => row.id === reportA.id);
  assert.ok(report, "daily report missing from the list");
  assert.equal(report.location, null);
  assert.equal(report.locationId, null);
  assert.doesNotMatch(JSON.stringify(report), /Pond A/);
});

test("getAnimal and listAnimals hide foreign location, parent and litter identifiers", async () => {
  const single = await divisionManager.json("GET", `/api/animals/${animalA.id}`);
  assert.equal(single.status, 200, JSON.stringify(single.data));
  assert.equal(single.data.location, null);
  assert.equal(single.data.locationId, null);
  assert.equal(single.data.sireId, null);
  assert.equal(single.data.litterId, null);
  assert.equal(single.data.litter, null);
  assert.doesNotMatch(JSON.stringify(single.data), /AQUA-LEGACY-1|Pond A/);

  const list = await divisionManager.json("GET", "/api/animals");
  assert.equal(list.status, 200, JSON.stringify(list.data));
  const row = list.data.find((animal) => animal.id === animalA.id);
  assert.ok(row, "animal missing from the list");
  assert.equal(row.locationId, null);
  assert.equal(row.sireId, null);
  assert.equal(row.litterId, null);
  assert.doesNotMatch(JSON.stringify(row), /AQUA-LEGACY-1|Pond A/);
});

test("own-division nested relations remain visible", async () => {
  const product = await db.product.create({
    data: { orgId: org.id, divisionId: rab.id, name: "Own Product A", price: 50 }
  });
  const good = await db.finishedGood.create({
    data: { orgId: org.id, divisionId: rab.id, name: "Own Good A", unit: "kg", productId: product.id }
  });
  const response = await divisionManager.json("GET", "/api/feed/finished-goods");
  assert.equal(response.status, 200, JSON.stringify(response.data));
  const visible = response.data.find((row) => row.id === good.id);
  assert.ok(visible, "own finished good missing");
  assert.equal(visible.productId, product.id);
  assert.equal(visible.product?.name, "Own Product A");
});

test("invalid order relationship writes are rejected before mutation", async () => {
  const before = await db.order.count();
  const response = await divisionManager.json("POST", "/api/orders", {
    customerId: customer.id,
    divisionId: rab.id,
    items: [{ animalId: animalB.id, quantity: 1, unitPrice: 1 }]
  });
  assert.equal(response.status, 400, JSON.stringify(response.data));
  assert.equal(await db.order.count(), before);
});

test("invalid report relationship writes are rejected before mutation", async () => {
  const before = await db.dailyReport.count();
  const response = await divisionManager.json("POST", "/api/daily-reports", {
    divisionId: rab.id,
    locationId: aquaLocation.id,
    notes: "Cross-division location"
  });
  assert.equal(response.status, 400, JSON.stringify(response.data));
  assert.equal(await db.dailyReport.count(), before);
});

test("cross-organisation email existence is not disclosed", async () => {
  const otherOrg = await db.organisation.create({ data: { name: "Other Organisation" } });
  await db.user.create({
    data: {
      orgId: otherOrg.id,
      name: "External User",
      email: "external@test.local",
      passwordHash: "x",
      role: "OPERATIONS_MANAGER"
    }
  });
  const sameOrg = await db.user.create({
    data: {
      orgId: org.id,
      name: "Same Org User",
      email: "same-org@test.local",
      passwordHash: "x",
      role: "OPERATIONS_MANAGER"
    }
  });
  const cross = await admin.json("POST", "/api/users", {
    name: "Probe",
    email: "external@test.local",
    password: "probe-password-123",
    role: "OPERATIONS_MANAGER"
  });
  const same = await admin.json("POST", "/api/users", {
    name: "Probe",
    email: sameOrg.email,
    password: "probe-password-123",
    role: "OPERATIONS_MANAGER"
  });
  assert.equal(cross.status, 409);
  assert.equal(same.status, 409);
  assert.equal(cross.data.error, same.data.error);
  assert.doesNotMatch(cross.data.error, /external|other organisation|org/i);
  assert.equal(await db.user.count({ where: { email: "external@test.local" } }), 1);
});
