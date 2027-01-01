import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { resetTestDatabase } from "../../src/lib/db/safety.mjs";
import { ZodError } from "zod";
import { prisma } from "../../src/lib/db";
import { ApiError } from "../../src/lib/errors";
import * as forecasting from "../../src/lib/services/forecasting";
import type { Actor } from "../../src/lib/permissions";

let admin: Actor;
let manager: Actor;
let executive: Actor;
let marketing: Actor;
let outsider: Actor;
let divisionA: string;
let divisionB: string;

const DAY = 24 * 60 * 60 * 1000;

/** A day `offset` days before today, at local midday so the window boundary cannot clip it. */
function dayAgo(offset: number): Date {
  const date = new Date(Date.now() - offset * DAY);
  date.setHours(12, 0, 0, 0);
  return date;
}

async function rejected(promise: Promise<unknown>, status: number, pattern?: RegExp) {
  await assert.rejects(promise, (error: unknown) => {
    if (error instanceof ZodError) {
      assert.equal(status, 400, `input was rejected but the expected status was ${status}`);
      return true;
    }
    assert.ok(error instanceof ApiError, `expected ApiError, received ${String(error)}`);
    assert.equal(error.status, status);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

before(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for the atomicity tests.");
  resetTestDatabase(process.env.DATABASE_URL);

  const org = await prisma.organisation.create({ data: { name: "Forecast Test Farm", currency: "NGN" } });
  const otherOrg = await prisma.organisation.create({ data: { name: "Neighbouring Farm", currency: "NGN" } });
  const a = await prisma.division.create({ data: { orgId: org.id, name: "Poultry", code: "PLT" } });
  const b = await prisma.division.create({ data: { orgId: org.id, name: "Rabbitry", code: "RAB" } });
  const foreign = await prisma.division.create({ data: { orgId: otherOrg.id, name: "Foreign", code: "FOR" } });
  divisionA = a.id;
  divisionB = b.id;

  const user = async (name: string, role: string, orgId: string, grants: { divisionId: string; level: string }[] = []) =>
    prisma.user.create({
      data: {
        orgId,
        name,
        email: `${name.toLowerCase().replaceAll(" ", "-")}@test.local`,
        passwordHash: "not-used-in-tests",
        role: role as never,
        divisionAccess: { create: grants as never }
      }
    });

  const adminUser = await user("Forecast Admin", "ADMIN", org.id);
  const managerUser = await user("Forecast Manager", "OPERATIONS_MANAGER", org.id, [
    { divisionId: divisionA, level: "WRITE" }
  ]);
  const executiveUser = await user("Forecast Executive", "EXECUTIVE", org.id);
  const marketingUser = await user("Forecast Marketing", "MARKETING", org.id, [
    { divisionId: divisionA, level: "WRITE" }
  ]);
  const outsiderUser = await user("Forecast Outsider", "ADMIN", otherOrg.id, [
    { divisionId: foreign.id, level: "WRITE" }
  ]);

  const actor = (row: { id: string; orgId: string; name: string }, role: Actor["role"], flags = false): Actor => ({
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    role,
    canAccessRecipes: flags,
    canAccessFinance: flags
  });

  admin = actor(adminUser, "ADMIN", true);
  manager = actor(managerUser, "OPERATIONS_MANAGER");
  executive = actor(executiveUser, "EXECUTIVE");
  marketing = actor(marketingUser, "MARKETING");
  outsider = actor(outsiderUser, "ADMIN", true);

  // Division A is well observed: 20 consecutive days of daily reports and measured harvests.
  for (let offset = 0; offset < 20; offset += 1) {
    await prisma.dailyReport.create({
      data: {
        divisionId: divisionA,
        authorId: adminUser.id,
        reportDate: dayAgo(offset),
        workCompleted: "Routine operations"
      }
    });
    await prisma.harvestRecord.create({
      data: {
        divisionId: divisionA,
        product: "Eggs",
        harvestedAt: dayAgo(offset),
        quantity: 10,
        quantityUnit: "kg",
        quantityStatus: "MEASURED",
        provenance: "PRIMARY",
        recordedById: adminUser.id
      }
    });
  }

  // A harvest nobody weighed, carrying a number somebody typed but never established as a
  // measurement. The status must decide, so this must not reach the sample as 99 kg.
  await prisma.harvestRecord.create({
    data: {
      divisionId: divisionA,
      product: "Eggs",
      harvestedAt: dayAgo(0),
      quantity: 99,
      quantityUnit: "kg",
      quantityStatus: "UNKNOWN",
      provenance: "PRIMARY",
      recordedById: adminUser.id
    }
  });

  // Division B is barely observed: three days only.
  for (let offset = 0; offset < 3; offset += 1) {
    await prisma.dailyReport.create({
      data: { divisionId: divisionB, authorId: adminUser.id, reportDate: dayAgo(offset), workCompleted: "Routine" }
    });
    await prisma.harvestRecord.create({
      data: {
        divisionId: divisionB,
        product: "Rabbit meat",
        harvestedAt: dayAgo(offset),
        quantity: 4,
        quantityUnit: "kg",
        quantityStatus: "MEASURED",
        provenance: "PRIMARY",
        recordedById: adminUser.id
      }
    });
  }
});

after(async () => {
  await prisma.$disconnect();
});

test("a well-observed division yields a projection derived from its own harvest records", async () => {
  const forecast = await forecasting.generateForecast(manager, {
    divisionId: divisionA,
    metric: "HARVEST_YIELD",
    method: "MOVING_AVERAGE",
    basisDays: 28,
    horizonDays: 7
  });

  assert.equal(forecast.state, "PROJECTED");
  assert.equal(forecast.observedDays, 20);
  assert.equal(forecast.expectedDays, 28);
  assert.equal(forecast.unit, "kg");
  assert.equal(forecast.gap, null);
  assert.ok(forecast.projectedTotal !== null);
  assert.ok(Math.abs((forecast.projectedTotal ?? 0) - 70) < 0.5, `expected ~70 kg, saw ${forecast.projectedTotal}`);
  assert.ok(forecast.lowerBound !== null && forecast.lowerBound <= (forecast.projectedTotal ?? 0));
  assert.ok(forecast.upperBound !== null && forecast.upperBound >= (forecast.projectedTotal ?? 0));
  assert.match(forecast.assumption ?? "", /not a confidence interval/);
});

test("the stored basis carries the daily sample and the rows that were excluded", async () => {
  const [forecast] = await forecasting.listForecasts(admin, { divisionId: divisionA, metric: "HARVEST_YIELD", limit: "1" });
  assert.ok(forecast);
  const basis = forecast.basis as { days: { date: string; value: number }[]; excluded: { unquantified: number } };
  assert.equal(basis.days.length, 20);
  assert.ok(basis.days.every((day) => day.value === 10), "every observed day contributed its measured 10 kg");
  assert.equal(basis.excluded.unquantified, 1, "the unweighed harvest must be reported as excluded, not summed as zero");
});

test("a barely observed division records an insufficient basis instead of projecting a number", async () => {
  // Admin is org-wide; the point of this test is the basis, not the grant.
  const forecast = await forecasting.generateForecast(admin, {
    divisionId: divisionB,
    metric: "HARVEST_YIELD",
    basisDays: 28,
    horizonDays: 7
  });

  assert.equal(forecast.state, "INSUFFICIENT");
  assert.equal(forecast.projectedTotal, null, "an unprojectable basis must not report zero");
  assert.equal(forecast.observedTotal, null);
  assert.equal(forecast.lowerBound, null);
  assert.equal(forecast.assumption, null);
  assert.match(forecast.gap ?? "", /Only 3 of 28 days/);
});

test("generating a forecast writes no operational record", async () => {
  const harvestsBefore = await prisma.harvestRecord.count();
  const reportsBefore = await prisma.dailyReport.count();
  const movementsBefore = await prisma.stockMovement.count();

  await forecasting.generateForecast(admin, { divisionId: divisionA, metric: "HARVEST_YIELD", basisDays: 28, horizonDays: 3 });

  assert.equal(await prisma.harvestRecord.count(), harvestsBefore, "a derived forecast must not create harvests");
  assert.equal(await prisma.dailyReport.count(), reportsBefore, "a derived forecast must not create reports");
  assert.equal(await prisma.stockMovement.count(), movementsBefore, "a derived forecast must not move stock");
});

test("every generated forecast carries exactly one audit event naming its division", async () => {
  const forecast = await forecasting.generateForecast(admin, {
    divisionId: divisionA,
    metric: "HARVEST_YIELD",
    basisDays: 28,
    horizonDays: 5
  });
  const events = await prisma.auditEvent.findMany({ where: { entityId: forecast.id } });
  assert.equal(events.length, 1);
  assert.equal(events[0].action, "forecast.generate");
  assert.equal(events[0].entityType, "Forecast");
  assert.equal(events[0].divisionId, divisionA);
  assert.equal(events[0].actorId, admin.id);
});

test("reading is allowed to a read-only executive but generating is not", async () => {
  const listed = await forecasting.listForecasts(executive, { divisionId: divisionA });
  assert.ok(Array.isArray(listed));
  await rejected(forecasting.generateForecast(executive, { divisionId: divisionA, metric: "MORTALITY" }), 403);
});

test("a role without operational write cannot generate a forecast", async () => {
  await rejected(forecasting.generateForecast(marketing, { divisionId: divisionA, metric: "MORTALITY" }), 403);
});

test("a manager cannot forecast a division they do not hold", async () => {
  await rejected(forecasting.generateForecast(manager, { divisionId: divisionB, metric: "MORTALITY" }), 403);
});

test("another organisation cannot reach this division at all, and cannot probe that it exists", async () => {
  // Cross-organisation refusals are 404 by design (the division is concealed so the refusal
  // cannot be used to enumerate another tenant), while an in-organisation permission failure
  // is 403. Both must refuse; the status is what distinguishes concealment from denial.
  await rejected(forecasting.generateForecast(outsider, { divisionId: divisionA, metric: "MORTALITY" }), 404, /Division not found/);
  await rejected(forecasting.listForecasts(outsider, { divisionId: divisionA }), 404, /Division not found/);
});

test("a forecast from another division is not readable through the id", async () => {
  const forecast = await forecasting.generateForecast(admin, {
    divisionId: divisionB,
    metric: "HARVEST_YIELD",
    basisDays: 28,
    horizonDays: 3
  });
  await rejected(forecasting.readForecast(manager, forecast.id), 403);
});

test("listing without a division filter is scoped to the divisions the actor can see", async () => {
  const visible = await forecasting.listForecasts(manager, {});
  assert.ok(visible.length > 0);
  assert.ok(visible.every((row) => row.divisionId === divisionA), "a manager must not see another division's forecasts");
});

test("an invalid metric or horizon is rejected before any row is written", async () => {
  const before = await prisma.forecast.count();
  await rejected(forecasting.generateForecast(admin, { divisionId: divisionA, metric: "NOT_A_METRIC" }), 400);
  await rejected(
    forecasting.generateForecast(admin, { divisionId: divisionA, metric: "HARVEST_YIELD", horizonDays: 0 }),
    400
  );
  assert.equal(await prisma.forecast.count(), before);
});
