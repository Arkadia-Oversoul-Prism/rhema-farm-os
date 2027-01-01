import { before, test } from "node:test";
import assert from "node:assert/strict";
import { resetTestDatabase } from "../../src/lib/db/safety.mjs";
import { ZodError } from "zod";
import { prisma } from "../../src/lib/db";
import { ApiError } from "../../src/lib/errors";
import * as workforce from "../../src/lib/services/workforce";
import type { Actor } from "../../src/lib/permissions";

let admin: Actor;
let manager: Actor;
let executive: Actor;
let outsider: Actor;
let divisionA: string;
let divisionB: string;
let divisionForeign: string;
let workerId: string;
let workerInOtherOrgId: string;
let forklift: string;
let firstAid: string;

const HOUR = 60 * 60 * 1000;

function inHours(offset: number): Date {
  return new Date(Date.now() + offset * HOUR);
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

  const org = await prisma.organisation.create({ data: { name: "Workforce Test Farm", currency: "NGN" } });
  const otherOrg = await prisma.organisation.create({ data: { name: "Neighbouring Farm", currency: "NGN" } });
  const a = await prisma.division.create({ data: { orgId: org.id, name: "Poultry", code: "PLT" } });
  const b = await prisma.division.create({ data: { orgId: org.id, name: "Rabbitry", code: "RAB" } });
  const foreign = await prisma.division.create({ data: { orgId: otherOrg.id, name: "Foreign", code: "FOR" } });
  divisionA = a.id;
  divisionB = b.id;
  divisionForeign = foreign.id;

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

  const adminUser = await user("Work Admin", "ADMIN", org.id);
  // The Chief of Operations holds grants in two divisions on purpose: the domain must not narrow
  // the role to one of them.
  const managerUser = await user("Work Coo", "OPERATIONS_MANAGER", org.id, [
    { divisionId: divisionA, level: "WRITE" },
    { divisionId: divisionB, level: "WRITE" }
  ]);
  const executiveUser = await user("Work Executive", "EXECUTIVE", org.id);
  const worker = await user("Work Hand", "MARKETING", org.id, [{ divisionId: divisionA, level: "READ" }]);
  const foreignUser = await user("Work Foreign", "ADMIN", otherOrg.id, [
    { divisionId: divisionForeign, level: "WRITE" }
  ]);
  workerId = worker.id;
  workerInOtherOrgId = foreignUser.id;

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
  outsider = actor(foreignUser, "ADMIN", true);

  forklift = (
    await workforce.createCompetency(admin, { name: "Forklift operation", description: "Mill and store" })
  ).id;
  firstAid = (
    await workforce.createCompetency(admin, { name: "First aid", requiresEvidence: false })
  ).id;
});

async function makeShift(overrides: Record<string, unknown> = {}) {
  return workforce.createShift(admin, {
    divisionId: divisionA,
    title: "Morning mill",
    startsAt: inHours(24),
    endsAt: inHours(32),
    requiredHeadcount: 2,
    ...overrides
  });
}

test("a shift with no recorded headcount reports unknown cover rather than full cover", async () => {
  const shift = await makeShift({ title: "Unstated requirement", requiredHeadcount: null });
  assert.equal(shift.requiredHeadcount, null);
  assert.equal(shift.coverage.state, "UNKNOWN");
  assert.equal(shift.coverage.shortfall, null);

  await workforce.assignShift(admin, shift.id, { userId: workerId });
  await prisma.shiftAssignment.updateMany({ where: { shiftId: shift.id }, data: { status: "CONFIRMED" } });

  const after = await workforce.readShift(admin, shift.id);
  assert.equal(after.coverage.confirmed, 1);
  // One confirmed person on a shift with no stated requirement is still unknown, not filled.
  assert.equal(after.coverage.state, "UNKNOWN");
});

test("an invitation is not cover until the assignee confirms, and only the assignee may confirm", async () => {
  const shift = await makeShift({ title: "Evening feed" });
  const assignment = await workforce.assignShift(admin, shift.id, { userId: workerId, role: "Feeding" });
  assert.equal(assignment.status, "INVITED");

  let view = await workforce.readShift(admin, shift.id);
  assert.equal(view.coverage.state, "UNFILLED");
  assert.equal(view.coverage.confirmed, 0);

  const worker: Actor = { id: workerId, orgId: admin.orgId, name: "Work Hand", role: "MARKETING", canAccessRecipes: false, canAccessFinance: false };
  // The assignee answers their own invitation without holding `ops:write`.
  await workforce.respondToAssignment(worker, shift.id, { status: "CONFIRMED" });
  view = await workforce.readShift(admin, shift.id);
  assert.equal(view.coverage.confirmed, 1);
  assert.equal(view.coverage.state, "PARTIAL");

  // An actor who is not on the shift cannot answer for it.
  await rejected(workforce.respondToAssignment(admin, shift.id, { status: "CONFIRMED" }), 404, /not assigned/);
});

test("a claim of competence never satisfies a mandatory requirement, and the gap is reported", async () => {
  const shift = await makeShift({
    title: "Mill loading",
    requirements: [{ competencyId: forklift, mandatory: true }]
  });
  assert.equal(shift.requirements.length, 1);

  await workforce.assignShift(admin, shift.id, { userId: workerId });
  const beforeAssessment = await workforce.listAssignments(admin, shift.id);
  assert.equal(beforeAssessment[0].competency.verdict, "INCOMPLETE");
  assert.deepEqual(beforeAssessment[0].competency.missing.map((entry: { name: string }) => entry.name), [
    "Forklift operation"
  ]);

  // An assessment without evidence is refused when the definition asks for evidence.
  await rejected(workforce.assessCompetency(admin, forklift, { userId: workerId }), 400, /evidence/);

  await workforce.assessCompetency(admin, forklift, { userId: workerId, evidenceRef: "SITE-SIGN-OFF-001" });
  const afterAssessment = await workforce.listAssignments(admin, shift.id);
  assert.equal(afterAssessment[0].competency.verdict, "VERIFIED");
});

test("a lapsed assessment reopens the requirement it used to satisfy", async () => {
  const shift = await makeShift({
    title: "Mill supervisor",
    requirements: [{ competencyId: firstAid, mandatory: true }]
  });
  await workforce.assignShift(admin, shift.id, { userId: workerId });

  await workforce.assessCompetency(admin, firstAid, {
    userId: workerId,
    expiresAt: new Date(Date.now() - 24 * HOUR).toISOString()
  });
  const graded = await workforce.listAssignments(admin, shift.id);
  assert.equal(graded[0].competency.verdict, "INCOMPLETE");
  assert.deepEqual(graded[0].competency.missing.map((entry: { name: string }) => entry.name), ["First aid"]);
});

test("a completed training record does not become an assessment", async () => {
  const record = await workforce.recordTraining(admin, {
    userId: workerId,
    title: "Mill safety induction",
    kind: "SAFETY",
    status: "COMPLETED",
    completedAt: new Date(Date.now() - HOUR).toISOString(),
    divisionId: divisionA,
    competencyId: forklift
  });
  assert.equal(record.status, "COMPLETED");

  const holding = await prisma.workerCompetency.findUnique({
    where: { userId_competencyId: { userId: workerId, competencyId: forklift } }
  });
  // The holding exists only because an assessment was made elsewhere in this suite; the training
  // record itself must not create or upgrade one.
  assert.equal(holding?.evidenceRef, "SITE-SIGN-OFF-001");

  // A completed record needs its completion date, and an incomplete one must not carry one.
  await rejected(
    workforce.recordTraining(admin, { userId: workerId, title: "Chainsaw", status: "COMPLETED" }),
    400,
    /completed/
  );
  await rejected(
    workforce.recordTraining(admin, {
      userId: workerId,
      title: "Chainsaw",
      status: "PLANNED",
      completedAt: new Date().toISOString()
    }),
    400,
    /completed/
  );
});

test("a shift lifecycle refuses transitions that would rewrite history", async () => {
  const shift = await makeShift({ title: "Publish me" });
  const published = await workforce.publishShift(admin, shift.id);
  assert.equal(published.status, "PUBLISHED");
  assert.ok(published.publishedAt);
  await rejected(workforce.publishShift(admin, shift.id), 409, /draft/);

  const cancelled = await workforce.cancelShift(admin, shift.id);
  assert.equal(cancelled.status, "CANCELLED");
  await rejected(workforce.cancelShift(admin, shift.id), 409, /already cancelled/);
  await rejected(workforce.assignShift(admin, shift.id, { userId: workerId }), 409, /cancelled/);
});

test("another organisation's division and people are invisible, not merely refused by name", async () => {
  await rejected(
    workforce.createShift(outsider, {
      divisionId: divisionA,
      title: "Cross tenant",
      startsAt: inHours(1),
      endsAt: inHours(2)
    }),
    404,
    /Division not found/
  );

  const shift = await makeShift({ title: "Tenant scope" });
  // A foreign user id must not be assignable, and must look absent rather than refused-for-being-foreign.
  await rejected(workforce.assignShift(admin, shift.id, { userId: workerInOtherOrgId }), 404, /Person not found/);

  const foreignShifts = await workforce.listShifts(outsider, {});
  assert.equal(foreignShifts.length, 0, "a foreign admin must see no shifts from this organisation");
});

test("a division grant restricts what the Chief of Operations can reach, and spans both grants", async () => {
  const shiftB = await makeShift({ title: "Rabbitry night", divisionId: divisionB });
  // The same actor reaches both divisions because it holds a grant in each.
  const visible = await workforce.listShifts(manager, {});
  assert.ok(visible.some((row) => row.id === shiftB.id));
  assert.ok(visible.every((row) => row.divisionId === divisionA || row.divisionId === divisionB));

  const executiveShifts = await workforce.listShifts(executive, {});
  assert.ok(executiveShifts.length > 0, "an executive reads organisation-wide");
  await rejected(
    workforce.createShift(executive, {
      divisionId: divisionA,
      title: "Executive write",
      startsAt: inHours(3),
      endsAt: inHours(4)
    }),
    403
  );
});

test("operational responsibilities record accountability and change no authority", async () => {
  const payload = {
    userId: workerId,
    title: "Chief of Operations",
    scope: "ORGANISATION" as const
  };
  const created = await workforce.assignResponsibility(admin, payload);
  assert.equal(created.scope, "ORGANISATION");
  assert.equal(created.divisionId, null);

  // A second, division-scoped responsibility for the same person is allowed: accountability is
  // not exclusive, which is what keeps a cross-division remit expressible.
  const divisionScoped = await workforce.assignResponsibility(admin, {
    userId: workerId,
    title: "Poultry lead",
    scope: "DIVISION",
    divisionId: divisionA
  });
  assert.equal(divisionScoped.scope, "DIVISION");

  const list = await workforce.listResponsibilities(admin, { userId: workerId });
  assert.equal(list.length, 2);

  // Recording a responsibility must not have granted anything: the worker still cannot write.
  await rejected(
    workforce.createShift(
      { id: workerId, orgId: admin.orgId, name: "Work Hand", role: "MARKETING", canAccessRecipes: false, canAccessFinance: false },
      { divisionId: divisionA, title: "Granted by responsibility?", startsAt: inHours(5), endsAt: inHours(6) }
    ),
    403
  );

  // A duplicate open responsibility is refused; an ORGANISATION row may not carry a division.
  await rejected(workforce.assignResponsibility(admin, { ...payload, title: "Chief of Operations" }), 409, /already holds/);
  await rejected(
    workforce.assignResponsibility(admin, { userId: workerId, title: "Confused", scope: "ORGANISATION", divisionId: divisionA }),
    400
  );
  // Recording a responsibility is an organisation-authority act.
  await rejected(
    workforce.assignResponsibility(manager, { userId: workerId, title: "Self appointment", scope: "ORGANISATION" }),
    403
  );
});

test("the roster states its own unknown, and every mutation is audited", async () => {
  const roster = await workforce.readRoster(admin, {});
  assert.ok(roster.shifts.length > 0);
  assert.ok(roster.tally.UNKNOWN > 0, "the unstated-headcount shift must be counted as unknown");
  assert.match(roster.note ?? "", /unknown rather than complete/);

  const actions = await prisma.auditEvent.findMany({ where: { action: { startsWith: "shift." } } });
  assert.ok(actions.some((event) => event.action === "shift.create"));
  assert.ok(actions.some((event) => event.action === "shift.publish"));
  assert.ok(actions.some((event) => event.action === "shift.assign"));
  assert.ok(actions.some((event) => event.action === "shift.respond"));

  const competencyEvents = await prisma.auditEvent.findMany({ where: { action: "competency.assess" } });
  assert.ok(competencyEvents.length > 0);
  assert.ok(
    await prisma.auditEvent.findFirst({ where: { action: "responsibility.assign" } }),
    "recording a responsibility must be auditable"
  );
});
