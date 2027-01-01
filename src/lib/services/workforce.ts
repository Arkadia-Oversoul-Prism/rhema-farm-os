import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { withAudit } from "../audit";
import {
  assertDivisionAccess,
  divisionScope,
  hasOrgWideAccess,
  resolveRecordDivision,
  visibleDivisionIds,
  withOrgWideRows
} from "../access";
import { hasCapability, type Actor } from "../permissions";
import {
  assessCompetencies,
  assessCoverage,
  effectiveCompetencyState,
  type HoldingLike,
  type RequirementLike
} from "../workforce-rules";

const isoDate = z.union([z.string(), z.date()]).transform((value, ctx) => {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "must be a valid ISO date" });
    return z.NEVER;
  }
  return date;
});

export const shiftInput = z
  .object({
    divisionId: z.string().min(1),
    title: z.string().min(2).max(160),
    startsAt: isoDate,
    endsAt: isoDate,
    requiredHeadcount: z.coerce.number().int().min(0).max(500).nullish(),
    notes: z.string().max(2000).nullish(),
    requirements: z
      .array(z.object({ competencyId: z.string().min(1), mandatory: z.boolean().default(true) }))
      .max(20)
      .default([])
  })
  .refine((value) => value.endsAt.getTime() > value.startsAt.getTime(), {
    message: "endsAt must be after startsAt",
    path: ["endsAt"]
  });

export const assignmentInput = z.object({
  userId: z.string().min(1),
  role: z.string().max(120).nullish()
});

export const assignmentResponseInput = z.object({
  status: z.enum(["CONFIRMED", "DECLINED", "COMPLETED", "NO_SHOW"])
});

export const competencyInput = z.object({
  name: z.string().min(2).max(160),
  description: z.string().max(2000).nullish(),
  divisionId: z.string().min(1).nullish(),
  requiresEvidence: z.boolean().default(true)
});

export const assessmentInput = z.object({
  userId: z.string().min(1),
  evidenceRef: z.string().max(500).nullish(),
  expiresAt: isoDate.nullish()
});

export const trainingInput = z.object({
  userId: z.string().min(1),
  title: z.string().min(2).max(200),
  kind: z.enum(["INDUCTION", "SAFETY", "TECHNICAL", "COMPLIANCE", "OTHER"]).default("OTHER"),
  status: z.enum(["PLANNED", "IN_PROGRESS", "COMPLETED", "NOT_COMPLETED"]).default("PLANNED"),
  completedAt: isoDate.nullish(),
  divisionId: z.string().min(1).nullish(),
  competencyId: z.string().min(1).nullish(),
  notes: z.string().max(2000).nullish()
});

export const responsibilityInput = z
  .object({
    userId: z.string().min(1),
    title: z.string().min(2).max(160),
    scope: z.enum(["DIVISION", "ORGANISATION"]).default("DIVISION"),
    divisionId: z.string().min(1).nullish(),
    startsAt: isoDate.optional(),
    endsAt: isoDate.nullish(),
    notes: z.string().max(2000).nullish()
  })
  .refine((value) => (value.scope === "ORGANISATION" ? !value.divisionId : Boolean(value.divisionId)), {
    message: "An ORGANISATION responsibility carries no division; a DIVISION responsibility requires one.",
    path: ["divisionId"]
  });

function requireOpsRead(actor: Actor, action: string) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, `You are not allowed to view ${action}.`);
}

function requireOpsWrite(actor: Actor, action: string) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, `You are not allowed to ${action}.`);
}

/** A user in another organisation must be indistinguishable from a user that does not exist. */
async function requireColleague(actor: Actor, userId: string) {
  const user = await prisma.user.findFirst({
    where: { id: userId, orgId: actor.orgId, isActive: true },
    select: { id: true, name: true }
  });
  if (!user) throw new ApiError(404, "Person not found.");
  return user;
}

async function requireCompetency(actor: Actor, competencyId: string) {
  const competency = await prisma.competency.findFirst({
    where: { id: competencyId, orgId: actor.orgId },
    select: { id: true, name: true, divisionId: true, requiresEvidence: true }
  });
  if (!competency) throw new ApiError(404, "Competency not found.");
  return competency;
}

function presentShift(
  shift: {
    id: string;
    divisionId: string;
    title: string;
    startsAt: Date;
    endsAt: Date;
    requiredHeadcount: number | null;
    status: string;
    notes: string | null;
    createdAt: Date;
    publishedAt: Date | null;
    assignments?: { status: string }[];
    requirements?: { competencyId: string; mandatory: boolean; competency?: { name: string } }[];
  },
  now = new Date()
) {
  const coverage = assessCoverage(shift.requiredHeadcount, shift.assignments ?? []);
  return {
    id: shift.id,
    divisionId: shift.divisionId,
    title: shift.title,
    startsAt: shift.startsAt,
    endsAt: shift.endsAt,
    status: shift.status,
    requiredHeadcount: shift.requiredHeadcount,
    coverage: {
      state: coverage.state,
      required: coverage.required,
      confirmed: coverage.confirmed,
      shortfall: coverage.shortfall,
      note: coverage.note
    },
    requirements: (shift.requirements ?? []).map((requirement) => ({
      competencyId: requirement.competencyId,
      name: requirement.competency?.name ?? null,
      mandatory: requirement.mandatory
    })),
    notes: shift.notes,
    createdAt: shift.createdAt,
    publishedAt: shift.publishedAt,
    observedAt: now
  };
}

export async function createShift(actor: Actor, input: unknown) {
  requireOpsWrite(actor, "create shifts");
  const data = shiftInput.parse(input);
  await assertDivisionAccess(actor, data.divisionId, "WRITE");

  const competencies = await Promise.all(
    data.requirements.map((requirement) => requireCompetency(actor, requirement.competencyId))
  );

  const created = await withAudit(
    (tx) =>
      tx.shift.create({
        data: {
          divisionId: data.divisionId,
          title: data.title,
          startsAt: data.startsAt,
          endsAt: data.endsAt,
          requiredHeadcount: data.requiredHeadcount ?? null,
          notes: data.notes ?? null,
          createdById: actor.id,
          requirements: {
            create: competencies.map((competency, index) => ({
              competencyId: competency.id,
              mandatory: data.requirements[index].mandatory
            }))
          }
        },
        include: { assignments: true, requirements: { include: { competency: { select: { name: true } } } } }
      }),
    (shift) => ({
      actorId: actor.id,
      action: "shift.create",
      entityType: "Shift",
      entityId: shift.id,
      divisionId: shift.divisionId,
      context: {
        requiredHeadcount: shift.requiredHeadcount,
        requirementCount: shift.requirements.length,
        startsAt: shift.startsAt.toISOString()
      }
    })
  );
  return presentShift(created);
}

export async function listShifts(
  actor: Actor,
  filters: { divisionId?: string; from?: string; to?: string; status?: string; limit?: string }
) {
  requireOpsRead(actor, "shifts");
  if (filters.divisionId) await assertDivisionAccess(actor, filters.divisionId, "READ");
  const ids = await visibleDivisionIds(actor);
  const limit = Math.min(Math.max(Number(filters.limit ?? 50) || 50, 1), 200);

  const rows = await prisma.shift.findMany({
    where: {
      ...(filters.divisionId ? { divisionId: filters.divisionId } : divisionScope(ids)),
      ...(filters.status ? { status: filters.status as never } : {}),
      ...(filters.from ? { endsAt: { gte: new Date(filters.from) } } : {}),
      ...(filters.to ? { startsAt: { lte: new Date(filters.to) } } : {})
    },
    orderBy: { startsAt: "asc" },
    take: limit,
    include: { assignments: true, requirements: { include: { competency: { select: { name: true } } } } }
  });
  return rows.map((row) => presentShift(row));
}

export async function readShift(actor: Actor, id: string) {
  requireOpsRead(actor, "shifts");
  const shift = await prisma.shift.findUnique({
    where: { id },
    include: { assignments: true, requirements: { include: { competency: { select: { name: true } } } } }
  });
  if (!shift) throw new ApiError(404, "Shift not found.");
  await assertDivisionAccess(actor, shift.divisionId, "READ");
  return presentShift(shift);
}

export async function publishShift(actor: Actor, id: string) {
  requireOpsWrite(actor, "publish shifts");
  const shift = await prisma.shift.findUnique({ where: { id }, include: { assignments: true } });
  if (!shift) throw new ApiError(404, "Shift not found.");
  await assertDivisionAccess(actor, shift.divisionId, "WRITE");
  if (shift.status !== "DRAFT") {
    throw new ApiError(409, `Only a draft shift can be published; this one is ${shift.status}.`);
  }
  const published = await withAudit(
    (tx) =>
      tx.shift.update({
        where: { id },
        data: { status: "PUBLISHED", publishedAt: new Date() },
        include: { assignments: true, requirements: { include: { competency: { select: { name: true } } } } }
      }),
    (row) => ({
      actorId: actor.id,
      action: "shift.publish",
      entityType: "Shift",
      entityId: row.id,
      divisionId: row.divisionId,
      context: { publishedAt: row.publishedAt?.toISOString() ?? null, rostered: row.assignments.length }
    })
  );
  return presentShift(published);
}

export async function cancelShift(actor: Actor, id: string) {
  requireOpsWrite(actor, "cancel shifts");
  const shift = await prisma.shift.findUnique({ where: { id } });
  if (!shift) throw new ApiError(404, "Shift not found.");
  await assertDivisionAccess(actor, shift.divisionId, "WRITE");
  if (shift.status === "CANCELLED") throw new ApiError(409, "This shift is already cancelled.");
  const cancelled = await withAudit(
    (tx) =>
      tx.shift.update({
        where: { id },
        data: { status: "CANCELLED" },
        include: { assignments: true, requirements: { include: { competency: { select: { name: true } } } } }
      }),
    (row) => ({
      actorId: actor.id,
      action: "shift.cancel",
      entityType: "Shift",
      entityId: row.id,
      divisionId: row.divisionId,
      context: { previousStatus: shift.status }
    })
  );
  return presentShift(cancelled);
}

/**
 * Grades one person against the shift's competencies. It reports; it does not refuse. A farm may
 * deliberately roster a trainee alongside someone competent, and a refusal would make that
 * impossible while hiding the fact that the competence was never verified.
 */
async function gradeAssignment(shiftId: string, userId: string, now = new Date()) {
  const requirements = (await prisma.shiftCompetencyRequirement.findMany({
    where: { shiftId },
    include: { competency: { select: { id: true, name: true } } }
  })) as unknown as (RequirementLike & { competency: { id: string; name: string } })[];

  const holdings = await prisma.workerCompetency.findMany({
    where: { userId, competencyId: { in: requirements.map((requirement) => requirement.competencyId) } }
  });
  const byCompetency = new Map<string, HoldingLike>(
    holdings.map((holding) => [
      holding.competencyId,
      { state: holding.state, expiresAt: holding.expiresAt }
    ])
  );
  return assessCompetencies(
    requirements.map((requirement) => ({
      competencyId: requirement.competencyId,
      name: requirement.competency.name,
      mandatory: requirement.mandatory
    })),
    byCompetency,
    now
  );
}

export async function listAssignments(actor: Actor, shiftId: string) {
  requireOpsRead(actor, "shift assignments");
  const shift = await prisma.shift.findUnique({ where: { id: shiftId }, select: { divisionId: true } });
  if (!shift) throw new ApiError(404, "Shift not found.");
  await assertDivisionAccess(actor, shift.divisionId, "READ");

  const rows = await prisma.shiftAssignment.findMany({
    where: { shiftId },
    orderBy: { createdAt: "asc" },
    include: { user: { select: { id: true, name: true } } }
  });
  const now = new Date();
  return Promise.all(
    rows.map(async (row) => ({
      id: row.id,
      shiftId: row.shiftId,
      userId: row.userId,
      name: row.user.name,
      role: row.role,
      status: row.status,
      confirmedAt: row.confirmedAt,
      competency: await gradeAssignment(shiftId, row.userId, now)
    }))
  );
}

export async function assignShift(actor: Actor, shiftId: string, input: unknown) {
  requireOpsWrite(actor, "roster people onto shifts");
  const data = assignmentInput.parse(input);
  const shift = await prisma.shift.findUnique({ where: { id: shiftId }, select: { divisionId: true, status: true } });
  if (!shift) throw new ApiError(404, "Shift not found.");
  await assertDivisionAccess(actor, shift.divisionId, "WRITE");
  if (shift.status === "CANCELLED") throw new ApiError(409, "A cancelled shift cannot be staffed.");
  await requireColleague(actor, data.userId);

  const existing = await prisma.shiftAssignment.findUnique({
    where: { shiftId_userId: { shiftId, userId: data.userId } }
  });
  if (existing) throw new ApiError(409, "That person is already on this shift.");

  const created = await withAudit(
    (tx) =>
      tx.shiftAssignment.create({
        data: { shiftId, userId: data.userId, role: data.role ?? null, createdById: actor.id }
      }),
    (assignment) => ({
      actorId: actor.id,
      action: "shift.assign",
      entityType: "ShiftAssignment",
      entityId: assignment.id,
      divisionId: shift.divisionId,
      context: { shiftId, userId: data.userId, role: data.role ?? null, status: assignment.status }
    })
  );
  return { ...created, competency: await gradeAssignment(shiftId, data.userId) };
}

/**
 * The assignee answers their own invitation. This is deliberately not gated on `ops:write`: the
 * person being rostered is often not an operations manager, and refusing them would leave every
 * roster unconfirmed. Only the assignee may answer, and only for their own row.
 */
export async function respondToAssignment(actor: Actor, shiftId: string, input: unknown) {
  const data = assignmentResponseInput.parse(input);
  const assignment = await prisma.shiftAssignment.findUnique({
    where: { shiftId_userId: { shiftId, userId: actor.id } },
    include: { shift: { select: { divisionId: true, status: true } } }
  });
  if (!assignment) throw new ApiError(404, "You are not assigned to this shift.");
  if (assignment.shift.status === "CANCELLED") throw new ApiError(409, "This shift was cancelled.");

  const updated = await withAudit(
    (tx) =>
      tx.shiftAssignment.update({
        where: { id: assignment.id },
        data: {
          status: data.status,
          confirmedAt: data.status === "CONFIRMED" ? new Date() : assignment.confirmedAt
        }
      }),
    (row) => ({
      actorId: actor.id,
      action: "shift.respond",
      entityType: "ShiftAssignment",
      entityId: row.id,
      divisionId: assignment.shift.divisionId,
      context: { shiftId, status: row.status }
    })
  );
  return { ...updated, competency: await gradeAssignment(shiftId, actor.id) };
}

/** The roster view: every shift in the window, with cover stated or explicitly unknown. */
export async function readRoster(
  actor: Actor,
  filters: { divisionId?: string; from?: string; to?: string }
) {
  const shifts = await listShifts(actor, filters);
  const tally = shifts.reduce(
    (totals, shift) => {
      totals[shift.coverage.state] += 1;
      return totals;
    },
    { UNKNOWN: 0, UNFILLED: 0, PARTIAL: 0, FILLED: 0, OVERSTAFFED: 0 } as Record<string, number>
  );
  return {
    from: filters.from ?? null,
    to: filters.to ?? null,
    shifts,
    tally,
    note:
      tally.UNKNOWN > 0
        ? `${tally.UNKNOWN} shift(s) carry no recorded headcount, so their cover is unknown rather than complete.`
        : null
  };
}

/**
 * Defining a competency is an organisation-level act because a competency is shared vocabulary.
 * A division-scoped definition needs MANAGE on that division; an organisation-wide one needs
 * `user:manage`, so a division manager cannot silently define what "competent" means farm-wide.
 */
export async function createCompetency(actor: Actor, input: unknown) {
  const data = competencyInput.parse(input);
  if (data.divisionId) {
    await assertDivisionAccess(actor, data.divisionId, "MANAGE");
  } else if (!hasCapability(actor, "user:manage")) {
    throw new ApiError(403, "Only an organisation administrator can define an organisation-wide competency.");
  }

  const created = await withAudit(
    (tx) =>
      tx.competency.create({
        data: {
          orgId: actor.orgId,
          divisionId: data.divisionId ?? null,
          name: data.name,
          description: data.description ?? null,
          requiresEvidence: data.requiresEvidence
        }
      }),
    (competency) => ({
      actorId: actor.id,
      action: "competency.create",
      entityType: "Competency",
      entityId: competency.id,
      divisionId: competency.divisionId,
      context: { name: competency.name, requiresEvidence: competency.requiresEvidence }
    })
  );
  return created;
}

export async function listCompetencies(actor: Actor, filters: { divisionId?: string }) {
  requireOpsRead(actor, "competencies");
  const ids = await visibleDivisionIds(actor);
  // Organisation-wide definitions are visible to anyone who can see at least one division; a
  // division-scoped one only inside its division.
  const rows = await prisma.competency.findMany({
    where: {
      orgId: actor.orgId,
      ...(filters.divisionId
        ? { divisionId: filters.divisionId }
        : { OR: [{ divisionId: { in: ids } }, { divisionId: null }] })
    },
    orderBy: { name: "asc" },
    include: { holdings: { select: { userId: true, state: true, expiresAt: true } } }
  });
  const now = new Date();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    divisionId: row.divisionId,
    requiresEvidence: row.requiresEvidence,
    holders: row.holdings.map((holding) => ({
      userId: holding.userId,
      state: effectiveCompetencyState(holding, now)
    }))
  }));
}

/**
 * An assessment is judged, never inferred. It requires the same authority as defining the
 * competency, and it refuses to record ASSESSED without evidence when the definition asks for it,
 * because an assessment that rests on nothing is a claim wearing a verdict's clothes.
 */
export async function assessCompetency(actor: Actor, competencyId: string, input: unknown) {
  const data = assessmentInput.parse(input);
  const competency = await requireCompetency(actor, competencyId);
  if (competency.divisionId) {
    await assertDivisionAccess(actor, competency.divisionId, "MANAGE");
  } else if (!hasCapability(actor, "user:manage")) {
    throw new ApiError(403, "Only an organisation administrator can assess an organisation-wide competency.");
  }
  if (competency.requiresEvidence && !data.evidenceRef) {
    throw new ApiError(400, "This competency requires a reference to the evidence the assessment rests on.");
  }
  await requireColleague(actor, data.userId);

  const existing = await prisma.workerCompetency.findUnique({
    where: { userId_competencyId: { userId: data.userId, competencyId } }
  });

  const data_ = {
    state: "ASSESSED" as const,
    evidenceRef: data.evidenceRef ?? null,
    assessedById: actor.id,
    assessedAt: new Date(),
    expiresAt: data.expiresAt ?? null
  };

  const saved = await withAudit(
    (tx) =>
      existing
        ? tx.workerCompetency.update({ where: { id: existing.id }, data: data_ })
        : tx.workerCompetency.create({ data: { userId: data.userId, competencyId, ...data_ } }),
    (holding) => ({
      actorId: actor.id,
      action: "competency.assess",
      entityType: "WorkerCompetency",
      entityId: holding.id,
      divisionId: competency.divisionId,
      context: {
        competencyId,
        userId: data.userId,
        previousState: existing?.state ?? null,
        expiresAt: holding.expiresAt?.toISOString() ?? null,
        evidenceRef: holding.evidenceRef
      }
    })
  );
  return {
    id: saved.id,
    userId: saved.userId,
    competencyId: saved.competencyId,
    state: saved.state,
    effectiveState: effectiveCompetencyState(saved),
    evidenceRef: saved.evidenceRef,
    assessedAt: saved.assessedAt,
    expiresAt: saved.expiresAt
  };
}

/**
 * Training is recorded, not awarded. A COMPLETED record may support an assessment elsewhere, but it
 * never writes a competency holding: attending a course is not being judged competent.
 */
export async function recordTraining(actor: Actor, input: unknown) {
  requireOpsWrite(actor, "record training");
  const data = trainingInput.parse(input);
  await requireColleague(actor, data.userId);

  const divisionId =
    data.divisionId === null
      ? null
      : await resolveRecordDivision(actor, data.divisionId ?? undefined, "WRITE");
  if (data.competencyId) await requireCompetency(actor, data.competencyId);
  if (data.status === "COMPLETED" && !data.completedAt) {
    throw new ApiError(400, "A completed training record needs the date it was completed.");
  }
  if (data.status !== "COMPLETED" && data.completedAt) {
    throw new ApiError(400, "Only a completed training record carries a completion date.");
  }

  const created = await withAudit(
    (tx) =>
      tx.trainingRecord.create({
        data: {
          userId: data.userId,
          divisionId,
          title: data.title,
          kind: data.kind,
          status: data.status,
          completedAt: data.completedAt ?? null,
          competencyId: data.competencyId ?? null,
          recordedById: actor.id,
          notes: data.notes ?? null
        }
      }),
    (record) => ({
      actorId: actor.id,
      action: "training.record",
      entityType: "TrainingRecord",
      entityId: record.id,
      divisionId: record.divisionId,
      context: { userId: data.userId, status: record.status, competencyId: record.competencyId }
    })
  );
  return created;
}

export async function listTraining(actor: Actor, filters: { userId?: string; divisionId?: string; limit?: string }) {
  requireOpsRead(actor, "training records");
  if (filters.divisionId) await assertDivisionAccess(actor, filters.divisionId, "READ");
  const ids = await visibleDivisionIds(actor);
  const limit = Math.min(Math.max(Number(filters.limit ?? 50) || 50, 1), 200);

  return prisma.trainingRecord.findMany({
    where: {
      user: { orgId: actor.orgId },
      ...(filters.userId ? { userId: filters.userId } : {}),
      ...(filters.divisionId ? { divisionId: filters.divisionId } : withOrgWideRows(ids))
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    include: { user: { select: { id: true, name: true } } }
  });
}

/**
 * Recording who is accountable for what. It grants no authority: capability still comes from the
 * role matrix and DivisionAccess, so this function never consults — and nothing may consult — the
 * rows it writes when deciding access. An ORGANISATION-scoped responsibility exists precisely so a
 * single-division grant cannot describe the Chief of Operations, whose remit spans divisions.
 */
export async function assignResponsibility(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "user:manage")) {
    throw new ApiError(403, "Only an organisation administrator can record operational responsibilities.");
  }
  const data = responsibilityInput.parse(input);
  if (data.divisionId) await assertDivisionAccess(actor, data.divisionId, "MANAGE");
  await requireColleague(actor, data.userId);

  const active = await prisma.operationalResponsibility.findFirst({
    where: { orgId: actor.orgId, userId: data.userId, title: data.title, endsAt: null },
    select: { id: true }
  });
  if (active) throw new ApiError(409, "That person already holds an open responsibility with this title.");

  const created = await withAudit(
    (tx) =>
      tx.operationalResponsibility.create({
        data: {
          orgId: actor.orgId,
          divisionId: data.scope === "ORGANISATION" ? null : (data.divisionId ?? null),
          userId: data.userId,
          title: data.title,
          scope: data.scope,
          startsAt: data.startsAt ?? new Date(),
          endsAt: data.endsAt ?? null,
          recordedById: actor.id,
          notes: data.notes ?? null
        }
      }),
    (row) => ({
      actorId: actor.id,
      action: "responsibility.assign",
      entityType: "OperationalResponsibility",
      entityId: row.id,
      divisionId: row.divisionId,
      context: { userId: data.userId, title: row.title, scope: row.scope }
    })
  );
  return created;
}

export async function listResponsibilities(actor: Actor, filters: { userId?: string; divisionId?: string }) {
  requireOpsRead(actor, "operational responsibilities");
  if (filters.divisionId) await assertDivisionAccess(actor, filters.divisionId, "READ");
  const ids = await visibleDivisionIds(actor);

  // Organisation-scoped rows are visible to anyone with organisation-wide access, or to the holder.
  const rows = await prisma.operationalResponsibility.findMany({
    where: {
      orgId: actor.orgId,
      ...(filters.userId ? { userId: filters.userId } : {}),
      ...(filters.divisionId
        ? { divisionId: filters.divisionId }
        : {
            OR: [
              { divisionId: { in: ids } },
              ...(hasOrgWideAccess(actor) || !ids.length ? [{ divisionId: null }] : [{ userId: actor.id, divisionId: null }])
            ]
          })
    },
    orderBy: { createdAt: "desc" },
    include: { user: { select: { id: true, name: true } } }
  });
  return rows.map((row) => ({
    id: row.id,
    userId: row.userId,
    name: row.user.name,
    title: row.title,
    scope: row.scope,
    divisionId: row.divisionId,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    notes: row.notes
  }));
}
