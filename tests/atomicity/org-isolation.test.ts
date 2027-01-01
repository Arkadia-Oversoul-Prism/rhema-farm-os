import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { ZodError } from "zod";
import { prisma } from "../../src/lib/db";
import { ApiError } from "../../src/lib/errors";
import { assertDivisionAccess, visibleDivisionIds } from "../../src/lib/access";
import * as organisation from "../../src/lib/services/organisation";
import * as summary from "../../src/lib/services/summary";
import * as sales from "../../src/lib/services/sales";
import type { Actor } from "../../src/lib/permissions";

let orgA: string;
let orgB: string;
let divA: string;
let divB: string;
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
