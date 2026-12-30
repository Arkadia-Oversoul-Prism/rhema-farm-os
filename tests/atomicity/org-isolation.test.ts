import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ZodError } from "zod";
import { prisma } from "../../src/lib/db";
import { ApiError } from "../../src/lib/errors";
import { assertDivisionAccess, visibleDivisionIds } from "../../src/lib/access";
import * as organisation from "../../src/lib/services/organisation";
import * as summary from "../../src/lib/services/summary";
import * as sales from "../../src/lib/services/sales";
import * as finance from "../../src/lib/services/finance";
import type { Actor } from "../../src/lib/permissions";

let orgA: string;
let orgB: string;
let divA: string;
let divB: string;
let customerA: string;
let customerB: string;
let adminA: Actor;
let adminB: Actor;
let managerB: Actor;
let userA: string;

/** A refusal is either an ApiError or an input rejection; both stand for "not allowed". */
async function rejected(promise: Promise<unknown>, status: number, pattern?: RegExp) {
  await assert.rejects(promise, (error: unknown) => {
    if (error instanceof ZodError) {
      assert.equal(status, 400);
      return true;
    }
    assert.ok(error instanceof ApiError, `expected ApiError, received ${String(error)}`);
    assert.equal(error.status, status);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

before(async () => {
  execFileSync("npx", ["prisma", "migrate", "reset", "--force", "--skip-generate", "--skip-seed"], {
    env: process.env,
    stdio: "pipe"
  });

  const a = await prisma.organisation.create({ data: { name: "Alpha Farm", currency: "NGN" } });
  const b = await prisma.organisation.create({ data: { name: "Beta Farm", currency: "NGN" } });
  orgA = a.id;
  orgB = b.id;

  divA = (await prisma.division.create({ data: { orgId: orgA, name: "Alpha Livestock", code: "ALIV" } })).id;
  divB = (await prisma.division.create({ data: { orgId: orgB, name: "Beta Ponds", code: "BPND" } })).id;

  const rawA = await prisma.user.create({
    data: {
      orgId: orgA,
      name: "Alpha Admin",
      email: "alpha-admin@test.local",
      passwordHash: "not-used-in-tests",
      role: "ADMIN"
    }
  });
  const rawB = await prisma.user.create({
    data: {
      orgId: orgB,
      name: "Beta Admin",
      email: "beta-admin@test.local",
      passwordHash: "not-used-in-tests",
      role: "ADMIN"
    }
  });
  const rawManagerB = await prisma.user.create({
    data: {
      orgId: orgB,
      name: "Beta Manager",
      email: "beta-manager@test.local",
      passwordHash: "not-used-in-tests",
      role: "OPERATIONS_MANAGER",
      divisionAccess: { create: [{ divisionId: divB, level: "WRITE" }] }
    }
  });
  userA = rawA.id;

  customerA = (
    await prisma.customer.create({ data: { orgId: orgA, name: "Alpha Buyer", phone: "+234000000001" } })
  ).id;
  customerB = (
    await prisma.customer.create({ data: { orgId: orgB, name: "Beta Buyer", phone: "+234000000002" } })
  ).id;

  adminA = { id: rawA.id, orgId: rawA.orgId, name: rawA.name, role: "ADMIN", canAccessRecipes: true, canAccessFinance: true };
  adminB = { id: rawB.id, orgId: rawB.orgId, name: rawB.name, role: "ADMIN", canAccessRecipes: true, canAccessFinance: true };
  managerB = {
    id: rawManagerB.id,
    orgId: rawManagerB.orgId,
    name: rawManagerB.name,
    role: "OPERATIONS_MANAGER",
    canAccessRecipes: false,
    canAccessFinance: false
  };
});

after(async () => {
  await prisma.$disconnect();
});

test("negative control: both organisations' divisions really exist, so the filters below are what excludes them", async () => {
  const all = await prisma.division.findMany({ select: { id: true } });
  const ids = all.map((row) => row.id);
  assert.ok(ids.includes(divA), "the fixture must contain a division of the other organisation");
  assert.ok(ids.includes(divB));
  // The pre-repair shape: an org-wide actor produced `{}`, i.e. no filter at all.
  const unfiltered = await prisma.division.findMany({ where: {}, select: { id: true } });
  assert.ok(unfiltered.map((row) => row.id).includes(divA), "an unfiltered query still spans both organisations");
});

test("an administrator of another organisation is refused on this organisation's division, and concealed", async () => {
  await rejected(assertDivisionAccess(adminB, divA, "READ"), 404, /not found/i);
  await rejected(assertDivisionAccess(adminB, divA, "WRITE"), 404, /not found/i);
  await rejected(assertDivisionAccess(adminB, divA, "MANAGE"), 404, /not found/i);
  // In its own organisation the same actor is org-wide, so the same call passes.
  await assertDivisionAccess(adminB, divB, "MANAGE");
});

test("an in-organisation division the actor has no grant on is refused as a permission problem, not concealed", async () => {
  const outsider = { ...managerB, id: "no-grants", divisionAccess: undefined } as unknown as Actor;
  await rejected(assertDivisionAccess(outsider, divB, "READ"), 403, /do not have access/i);
  await rejected(assertDivisionAccess(managerB, divB, "MANAGE"), 403, /do not have access/i);
});

test("visible divisions are the actor's organisation only, expressed as concrete ids", async () => {
  const forAdminB = await visibleDivisionIds(adminB);
  assert.deepEqual(forAdminB.sort(), [divB].sort());
  assert.ok(!forAdminB.includes(divA), "another organisation's division must never be in scope");

  const forManagerB = await visibleDivisionIds(managerB);
  assert.deepEqual(forManagerB, [divB]);

  const forAdminA = await visibleDivisionIds(adminA);
  assert.deepEqual(forAdminA, [divA]);
});

test("division and location registers do not span organisations for an org-wide actor", async () => {
  const divisions = await organisation.listDivisions(adminB);
  assert.deepEqual(divisions.map((row) => row.id), [divB]);

  // A location created in the other organisation must not appear in either register.
  await prisma.location.create({ data: { divisionId: divA, name: "Alpha Barn" } });
  const locationsB = await organisation.listLocations(adminB);
  assert.deepEqual(locationsB, []);
  const locationsA = await organisation.listLocations(adminA);
  assert.deepEqual(locationsA.map((row) => row.name), ["Alpha Barn"]);
});

test("the operational summary counts this organisation's divisions only", async () => {
  const forB = await summary.operationalSummary(adminB);
  assert.deepEqual(forB.divisions.map((row) => row.id), [divB]);
  const forA = await summary.operationalSummary(adminA);
  assert.deepEqual(forA.divisions.map((row) => row.id), [divA]);
});

test("organisation settings do not disclose another organisation's people or divisions", async () => {
  const overviewB = await organisation.organisationOverview(adminB);
  assert.equal(overviewB.organisation.id, orgB);
  assert.deepEqual(overviewB.divisions.map((row) => row.id), [divB]);
  assert.ok(!overviewB.users.some((row) => row.email === "alpha-admin@test.local"), "another organisation's account must not be listed");

  const usersB = await organisation.listUsers(adminB);
  assert.deepEqual(usersB.map((row) => row.email).sort(), ["beta-admin@test.local", "beta-manager@test.local"]);
});

test("a new account and a new division belong to the actor's organisation, not to whichever organisation is first", async () => {
  const created = await organisation.createUser(adminB, {
    name: "Beta Operator",
    email: "beta-operator@test.local",
    password: "a-long-enough-password",
    role: "OPERATIONS_MANAGER",
    divisionIds: [divB]
  });
  const row = await prisma.user.findUniqueOrThrow({ where: { id: created.id } });
  assert.equal(row.orgId, orgB);

  const division = await organisation.createDivision(adminB, { name: "Beta Mill", code: "BMILL" });
  const divisionRow = await prisma.division.findUniqueOrThrow({ where: { id: division.id } });
  assert.equal(divisionRow.orgId, orgB);
});

test("a cross-organisation grant and a cross-organisation account are refused", async () => {
  await rejected(
    organisation.grantDivisionAccess(adminB, { userId: userA, divisionId: divB, level: "WRITE" }),
    404,
    /User not found/
  );
  await rejected(
    organisation.grantDivisionAccess(adminB, { userId: adminB.id, divisionId: divA, level: "WRITE" }),
    404,
    /Division not found/
  );
  await rejected(
    organisation.createUser(adminB, {
      name: "Cross Org",
      email: "cross-org@test.local",
      password: "a-long-enough-password",
      role: "MARKETING",
      divisionIds: [divA]
    }),
    400,
    /do not exist/
  );
});

test("resolving a division for another organisation's actor is concealed", async () => {
  await rejected(organisation.resolveDivisionForActor(adminB, divA), 404, /not found/i);
  const own = await organisation.resolveDivisionForActor(adminB, divB);
  assert.equal(own.id, divB);
});

test("a service that writes into a division is refused across organisations", async () => {
  await rejected(
    sales.createProduct(adminB, { divisionId: divA, name: "Cross Org Product", category: "PRODUCE", price: 10 }),
    404,
    /not found/i
  );
  // The same call inside the actor's own organisation is accepted, so the refusal above
  // is the tenancy boundary and not a blanket rejection of the service.
  const own = await sales.createProduct(adminB, {
    divisionId: divB,
    name: "Beta Product",
    category: "PRODUCE",
    price: 10
  });
  assert.ok(own.id);
});

test("negative control: both organisations' customers exist, so the register filter below is what excludes them", async () => {
  const all = await prisma.customer.findMany({ select: { id: true } });
  const ids = all.map((row) => row.id);
  assert.ok(ids.includes(customerA), "the fixture must contain a customer of the other organisation");
  assert.ok(ids.includes(customerB));
  // The pre-repair shape: `listCustomers` filtered nothing, so the register spanned tenants.
  const unfiltered = await prisma.customer.findMany({ where: {}, select: { id: true } });
  assert.ok(
    unfiltered.map((row) => row.id).includes(customerA),
    "an unfiltered customer query still spans both organisations, so the assertion has teeth"
  );
});

test("the customer register lists the actor's organisation only, including when searching", async () => {
  const forB = await sales.listCustomers(adminB);
  assert.deepEqual(forB.map((row) => row.name), ["Beta Buyer"]);
  const forA = await sales.listCustomers(adminA);
  assert.deepEqual(forA.map((row) => row.name), ["Alpha Buyer"]);

  // A search is a narrowing of the same register, never a way around the filter.
  assert.deepEqual(await sales.listCustomers(adminB, "Alpha"), []);
  assert.deepEqual((await sales.listCustomers(adminB, "Beta")).map((row) => row.name), ["Beta Buyer"]);
});

test("a new customer belongs to the actor's organisation, and the payload cannot choose it", async () => {
  const created = await sales.createCustomer(adminB, {
    name: "Beta Walk-in",
    phone: "+234000000003",
    // A caller that tries to name another tenant is ignored, not believed.
    orgId: orgA
  });
  const row = await prisma.customer.findUniqueOrThrow({ where: { id: created.id } });
  assert.equal(row.orgId, orgB);
});

test("an order cannot name another organisation's customer, and the refusal is concealed", async () => {
  const line = [{ description: "Maize", quantity: 2, unitPrice: 15 }];
  await rejected(sales.createOrder(adminB, { customerId: customerA, divisionId: divB, items: line }), 404, /Customer not found/i);

  // The same order inside the actor's own organisation is accepted, so the refusal above is
  // the tenancy boundary and not a blanket rejection of the service.
  const own = await sales.createOrder(adminB, { customerId: customerB, divisionId: divB, items: line });
  assert.ok(own.id);
});

test("a financial transaction cannot name another organisation's customer", async () => {
  const base = {
    type: "INCOME" as const,
    amount: 25,
    occurredAt: "2026-12-30",
    description: "Beta sale"
  };
  await rejected(finance.createTransaction(adminB, { ...base, customerId: customerA }), 404, /Customer not found/i);
  const own = await finance.createTransaction(adminB, { ...base, customerId: customerB, divisionId: divB });
  assert.ok(own.id);
});

test("the shipped backfill attributes only the customers its evidence agrees on", async () => {
  // Legacy rows: the column did not exist when they were written, so they carry no
  // organisation. They are inserted with raw SQL because the typed client now requires the
  // field to be *considered*, and this test is about what the migration does to rows that
  // predate it.
  const insert = async (id: string, name: string) => {
    await prisma.$executeRawUnsafe(
      `INSERT INTO "Customer" ("id", "name", "orgId") VALUES ($1, $2, NULL)`,
      id,
      name
    );
  };
  await insert("legacy-order-attributable", "Legacy Order Buyer");
  await insert("legacy-transaction-attributable", "Legacy Cash Buyer");
  await insert("legacy-ambiguous", "Legacy Two-Org Buyer");
  await insert("legacy-underivable", "Legacy Unknown Buyer");

  const order = (customerId: string, divisionId: string) =>
    prisma.order.create({
      data: {
        orderNumber: `LEG-${customerId}-${divisionId}`,
        customerId,
        divisionId,
        createdById: adminA.id
      }
    });
  await order("legacy-order-attributable", divA);
  await order("legacy-ambiguous", divA);
  await order("legacy-ambiguous", divB);

  // A transaction alone is enough evidence: its nullable division names the tenant.
  const account = await prisma.financialAccount.create({ data: { name: "Legacy Account", kind: "BUSINESS" } });
  await prisma.transaction.create({
    data: {
      accountId: account.id,
      divisionId: divB,
      type: "INCOME",
      amount: 10,
      occurredAt: new Date(),
      description: "Legacy cash sale",
      customerId: "legacy-transaction-attributable",
      recordedById: adminB.id
    }
  });

  // Execute the statement that ships, not a copy of it: locate the migration by directory
  // name and run every `UPDATE "Customer"` statement it contains.
  const migrationsRoot = join(process.cwd(), "prisma", "migrations");
  const dir = readdirSync(migrationsRoot).find((entry) => entry.endsWith("_customer_organisation"));
  assert.ok(dir, "the customer organisation migration must exist");
  const sql = readFileSync(join(migrationsRoot, dir, "migration.sql"), "utf8");
  // Comment lines are stripped before splitting, because the migration explains itself
  // between statements and a comment would otherwise be glued to the statement it precedes.
  const statements = sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
  const backfill = statements.filter((statement) => /^UPDATE\s+"Customer"/i.test(statement));
  assert.ok(backfill.length > 0, "the migration must carry the backfill statement in the extractable shape");
  for (const statement of backfill) await prisma.$executeRawUnsafe(statement);

  const read = async (id: string) =>
    (await prisma.customer.findUniqueOrThrow({ where: { id }, select: { orgId: true } })).orgId;

  assert.equal(await read("legacy-order-attributable"), orgA, "an order's division names the tenant");
  assert.equal(await read("legacy-transaction-attributable"), orgB, "a transaction's division names the tenant");
  assert.equal(
    await read("legacy-ambiguous"),
    null,
    "evidence spanning two organisations is no answer, so the row stays unattributed rather than being guessed"
  );
  assert.equal(
    await read("legacy-underivable"),
    null,
    "no evidence means unknown, and unknown is not zero and not the first organisation"
  );

  // Attribution decides visibility: the row the backfill could place is readable by its own
  // tenant, and the rows it could not place are readable by nobody.
  const forB = (await sales.listCustomers(adminB)).map((row) => row.name);
  assert.ok(forB.includes("Legacy Cash Buyer"), "a backfilled row is visible to the organisation it was attributed to");
  assert.ok(!forB.includes("Legacy Two-Org Buyer"), "an ambiguous row must not be guessed into a tenant");
  assert.ok(!forB.includes("Legacy Unknown Buyer"), "an underivable row must not leak into any register");
  const forA = (await sales.listCustomers(adminA)).map((row) => row.name);
  assert.ok(forA.includes("Legacy Order Buyer"));
  assert.ok(!forA.includes("Legacy Two-Org Buyer"));
});
