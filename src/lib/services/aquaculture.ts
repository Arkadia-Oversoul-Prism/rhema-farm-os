import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { recordAudit, withAudit } from "../audit";
import { assertDivisionAccess, divisionScope, visibleDivisionIds } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { requireFound, withSerializable } from "./common";
import { createMedia, discardMedia } from "./media";
import { parseDate } from "../http";

const unitTypeEnum = z.enum(["TANK", "POND", "HATCHERY"]);
const incidentTypeEnum = z.enum(["WATER_OUTAGE", "POWER_OUTAGE", "PUMP_FAILURE", "WATER_QUALITY", "DISEASE", "EQUIPMENT", "OTHER"]);

const optionalText = (max: number) => z.string().trim().max(max).optional();
const idempotencyKey = z.string().trim().min(8).max(200).optional();

type Db = Prisma.TransactionClient;


/**
 * An idempotency key identifies one immutable request, not merely one entity.
 * Replays are accepted only when every persisted business input matches.
 */
function assertIdempotencyReplayMatches(
  existing: Record<string, unknown>,
  expected: Record<string, unknown>,
  label: string
): void {
  const normalize = (value: unknown): unknown => {
    if (value === undefined || value === null) return null;
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "object" && value !== null && "toNumber" in value &&
        typeof (value as { toNumber?: unknown }).toNumber === "function") {
      return (value as { toNumber(): number }).toNumber();
    }
    return value;
  };
  for (const [field, expectedValue] of Object.entries(expected)) {
    if (normalize(existing[field]) !== normalize(expectedValue)) {
      throw new ApiError(409, `That idempotency key was already used for a different ${label} request.`);
    }
  }
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/**
 * Resolves and validates the unit/cycle/cohort relationship for an aquaculture
 * record. A cohort always determines its cycle; a supplied cycle must match.
 */
async function resolveScope(
  db: Db,
  input: { unitId: string; cycleId?: string | null; cohortId?: string | null }
) {
  const unit = requireFound(await db.aquacultureUnit.findUnique({ where: { id: input.unitId } }), "Unit not found.");
  let cycleId = input.cycleId ?? null;
  if (cycleId) {
    const cycle = requireFound(await db.aquacultureCycle.findUnique({ where: { id: cycleId } }), "Cycle not found.");
    if (cycle.unitId !== unit.id) throw new ApiError(400, "The cycle belongs to another unit.");
  }
  const cohort = input.cohortId
    ? requireFound(
        await db.fishCohort.findUnique({ where: { id: input.cohortId }, include: { cycle: true } }),
        "Cohort not found."
      )
    : null;
  if (cohort) {
    if (cohort.cycle.unitId !== unit.id) throw new ApiError(400, "The cohort belongs to another unit.");
    if (cycleId && cohort.cycleId !== cycleId) throw new ApiError(400, "The cohort belongs to another cycle.");
    if (!cycleId) cycleId = cohort.cycleId;
  }
  return { unit, cycleId, cohort };
}

function scopeUnitWhere(
  ids: string[] | null,
  filter: { divisionId?: string; unitId?: string }
): Prisma.AquacultureUnitWhereInput {
  const where: Prisma.AquacultureUnitWhereInput = {};
  if (filter.unitId) where.id = filter.unitId;
  if (filter.divisionId) where.divisionId = filter.divisionId;
  else if (ids !== null) where.divisionId = { in: ids };
  return where;
}

// --- Units, cycles and cohorts ---------------------------------------------

export const unitInput = z.object({
  divisionId: z.string().min(1),
  locationId: z.string().optional(),
  name: z.string().trim().min(1).max(80),
  type: unitTypeEnum,
  capacity: z.coerce.number().int().positive().optional(),
  notes: z.string().trim().max(1000).optional()
});

export async function createUnit(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record aquaculture units.");
  const data = unitInput.parse(input);
  await assertDivisionAccess(actor, data.divisionId, "WRITE");
  if (data.locationId) {
    const location = requireFound(await prisma.location.findUnique({ where: { id: data.locationId } }), "Location not found.");
    if (location.divisionId !== data.divisionId) throw new ApiError(400, "The location belongs to another division.");
  }
  return withAudit(
    (tx) =>
      tx.aquacultureUnit.create({
        data: {
          divisionId: data.divisionId,
          locationId: data.locationId,
          name: data.name,
          type: data.type,
          capacity: data.capacity,
          notes: data.notes
        }
      }),
    (unit) => ({
      actorId: actor.id,
      action: "aqua.unit.create",
      entityType: "AquacultureUnit",
      entityId: unit.id,
      divisionId: unit.divisionId,
      context: { name: unit.name, type: unit.type }
    })
  );
}

export async function listUnits(
  actor: Actor,
  divisionId?: string,
  options: { includeHistorical?: boolean } = {}
) {
  if (divisionId) await assertDivisionAccess(actor, divisionId, "READ");
  const ids = await visibleDivisionIds(actor);
  const cycleQuery = options.includeHistorical
    ? {
        orderBy: { startedAt: "desc" as const },
        include: { cohorts: { orderBy: { stockedAt: "asc" as const } } }
      }
    : { where: { status: "ACTIVE" as const, endedAt: null }, include: { cohorts: true } };
  return prisma.aquacultureUnit.findMany({
    where: divisionId ? { divisionId } : divisionScope(ids),
    orderBy: { name: "asc" },
    include: {
      division: { select: { id: true, name: true } },
      cycles: cycleQuery,
      incidents: { where: { status: { not: "RESOLVED" } }, orderBy: { startedAt: "desc" } }
    }
  });
}

export type CycleStateLike = { status: string; endedAt: Date | string | null };

/** Active means in progress: an ACTIVE status without a recorded end. */
export function isActiveCycle(cycle: CycleStateLike): boolean {
  return cycle.status === "ACTIVE" && cycle.endedAt == null;
}

export type AquacultureUnitSummary = {
  activeFish: number;
  activeCycles: number;
  historicalCycles: number;
  historicalCohorts: number;
};

export function summariseAquacultureUnits(
  units: Array<{ cycles: Array<CycleStateLike & { cohorts: Array<{ currentQuantity: number }> }> }>
): AquacultureUnitSummary {
  const summary: AquacultureUnitSummary = {
    activeFish: 0,
    activeCycles: 0,
    historicalCycles: 0,
    historicalCohorts: 0
  };
  for (const unit of units) {
    for (const cycle of unit.cycles) {
      if (isActiveCycle(cycle)) {
        summary.activeCycles += 1;
        for (const cohort of cycle.cohorts) summary.activeFish += cohort.currentQuantity;
      } else {
        summary.historicalCycles += 1;
        summary.historicalCohorts += cycle.cohorts.length;
      }
    }
  }
  return summary;
}

async function loadUnitForWrite(actor: Actor, unitId: string) {
  const unit = requireFound(await prisma.aquacultureUnit.findUnique({ where: { id: unitId } }), "Unit not found.");
  await assertDivisionAccess(actor, unit.divisionId, "WRITE");
  return unit;
}

export const cycleInput = z.object({
  unitId: z.string().min(1),
  name: z.string().trim().min(1).max(80),
  species: z.string().trim().max(60).optional(),
  startedAt: z.string(),
  broodstockRef: z.string().trim().max(120).optional(),
  targetQuantity: z.coerce.number().int().positive().optional(),
  notes: z.string().trim().max(1000).optional()
});

export async function createCycle(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record production cycles.");
  const data = cycleInput.parse(input);
  const unit = await loadUnitForWrite(actor, data.unitId);
  return withAudit(
    (tx) =>
      tx.aquacultureCycle.create({
        data: {
          unitId: unit.id,
          name: data.name,
          species: data.species ?? "Catfish",
          startedAt: parseDate(data.startedAt, "startedAt"),
          broodstockRef: data.broodstockRef,
          targetQuantity: data.targetQuantity,
          notes: data.notes
        }
      }),
    (cycle) => ({
      actorId: actor.id,
      action: "aqua.cycle.create",
      entityType: "AquacultureCycle",
      entityId: cycle.id,
      divisionId: unit.divisionId,
      context: { name: cycle.name, unitId: unit.id }
    })
  );
}

export async function listCycles(actor: Actor, unitId?: string) {
  if (unitId) {
    const unit = requireFound(await prisma.aquacultureUnit.findUnique({ where: { id: unitId } }), "Unit not found.");
    await assertDivisionAccess(actor, unit.divisionId, "READ");
  }
  const ids = await visibleDivisionIds(actor);
  return prisma.aquacultureCycle.findMany({
    where: unitId
      ? { unitId }
      : ids === null
        ? {}
        : { unit: { divisionId: { in: ids } } },
    orderBy: { startedAt: "desc" },
    include: {
      unit: { select: { id: true, name: true, type: true, divisionId: true } },
      cohorts: true,
      incidents: { where: { status: { not: "RESOLVED" } } }
    }
  });
}

export const cohortInput = z.object({
  cycleId: z.string().min(1),
  label: z.string().trim().min(1).max(80),
  quantity: z.coerce.number().int().positive(),
  avgWeightG: z.coerce.number().nonnegative().optional(),
  stage: z.string().trim().max(40).optional(),
  stockedAt: z.string().optional(),
  notes: z.string().trim().max(1000).optional()
});

export async function createCohort(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record fish cohorts.");
  const data = cohortInput.parse(input);
  const cycle = requireFound(await prisma.aquacultureCycle.findUnique({ where: { id: data.cycleId }, include: { unit: true } }), "Cycle not found.");
  await assertDivisionAccess(actor, cycle.unit.divisionId, "WRITE");

  return withAudit(
    (tx) =>
      tx.fishCohort.create({
        data: {
          cycleId: cycle.id,
          label: data.label,
          quantity: data.quantity,
          currentQuantity: data.quantity,
          avgWeightG: data.avgWeightG,
          stage: data.stage ?? "JUVENILE",
          stockedAt: data.stockedAt ? parseDate(data.stockedAt, "stockedAt") : new Date(),
          notes: data.notes
        }
      }),
    (cohort) => ({
      actorId: actor.id,
      action: "aqua.cohort.create",
      entityType: "FishCohort",
      entityId: cohort.id,
      divisionId: cycle.unit.divisionId,
      context: { label: cohort.label, quantity: cohort.quantity }
    })
  );
}

export async function listCohorts(actor: Actor, cycleId: string) {
  const cycle = requireFound(await prisma.aquacultureCycle.findUnique({ where: { id: cycleId }, include: { unit: true } }), "Cycle not found.");
  await assertDivisionAccess(actor, cycle.unit.divisionId, "READ");
  return prisma.fishCohort.findMany({ where: { cycleId }, orderBy: { stockedAt: "asc" }, include: { mortality: true } });
}

// --- Observations ----------------------------------------------------------

export const observationInput = z.object({
  unitId: z.string().min(1),
  cycleId: z.string().optional(),
  cohortId: z.string().optional(),
  kind: z.enum(["WATER_CHECK", "PUMP_CHECK", "FEEDING", "GROWTH", "GRADING", "OTHER"]),
  observedAt: z.string(),
  waterTempC: z.coerce.number().min(-5).max(60).optional(),
  ph: z.coerce.number().min(0).max(14).optional(),
  dissolvedOxygen: z.coerce.number().min(0).max(30).optional(),
  pumpRunning: z.boolean().optional(),
  powerAvailable: z.boolean().optional(),
  notes: z.string().trim().max(2000).optional()
});

export async function recordObservation(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record observations.");
  const data = observationInput.parse(input);
  const scope = await resolveScope(prisma, { unitId: data.unitId, cycleId: data.cycleId, cohortId: data.cohortId });
  await assertDivisionAccess(actor, scope.unit.divisionId, "WRITE");

  return withAudit(
    (tx) =>
      tx.aquacultureObservation.create({
        data: {
          unitId: scope.unit.id,
          cycleId: scope.cycleId,
          cohortId: scope.cohort?.id ?? null,
          kind: data.kind,
          observedAt: parseDate(data.observedAt, "observedAt"),
          waterTempC: data.waterTempC,
          ph: data.ph,
          dissolvedOxygen: data.dissolvedOxygen,
          pumpRunning: data.pumpRunning,
          powerAvailable: data.powerAvailable,
          notes: data.notes,
          recordedById: actor.id
        }
      }),
    (observation) => ({
      actorId: actor.id,
      action: "aqua.observation.record",
      entityType: "AquacultureObservation",
      entityId: observation.id,
      divisionId: scope.unit.divisionId,
      context: {
        kind: observation.kind,
        cohortId: observation.cohortId,
        pumpRunning: data.pumpRunning ?? null,
        powerAvailable: data.powerAvailable ?? null
      }
    })
  );
}

// --- Mortality (standalone, retained for backward compatibility) -----------

export const mortalityInput = z.object({
  cohortId: z.string().min(1),
  quantity: z.coerce.number().int().positive(),
  occurredAt: z.string(),
  cause: z.string().trim().max(500).optional()
});

export async function recordMortality(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record mortality.");
  const data = mortalityInput.parse(input);

  return withSerializable(async (tx) => {
    const cohort = requireFound(
      await tx.fishCohort.findUnique({ where: { id: data.cohortId }, include: { cycle: { include: { unit: true } } } }),
      "Cohort not found."
    );
    await assertDivisionAccess(actor, cohort.cycle.unit.divisionId, "WRITE");
    if (data.quantity > cohort.currentQuantity) {
      throw new ApiError(400, "Mortality cannot exceed the recorded stock in this cohort.");
    }
    const created = await tx.mortalityRecord.create({
      data: {
        cohortId: cohort.id,
        quantity: data.quantity,
        occurredAt: parseDate(data.occurredAt, "occurredAt"),
        cause: data.cause,
        recordedById: actor.id
      }
    });
    const changed = await tx.fishCohort.updateMany({
      where: { id: cohort.id, currentQuantity: cohort.currentQuantity },
      data: { currentQuantity: cohort.currentQuantity - data.quantity }
    });
    if (changed.count !== 1) throw new ApiError(409, "The cohort stock changed while saving. Please retry.");
    await recordAudit(
      {
        actorId: actor.id,
        action: "aqua.mortality.record",
        entityType: "MortalityRecord",
        entityId: created.id,
        divisionId: cohort.cycle.unit.divisionId,
        context: { cohortId: data.cohortId, quantity: data.quantity }
      },
      tx
    );
    return created;
  });
}

// --- Cohort recount ledger -------------------------------------------------

export const recountInput = z.object({
  unitId: z.string().min(1),
  cycleId: z.string().min(1),
  cohortId: z.string().min(1),
  resultingQuantity: z.coerce.number().int().min(0).max(1_000_000_000),
  method: z.enum(["VERIFIED_COUNT", "ESTIMATED_COUNT"]),
  methodDetails: optionalText(1000),
  reason: optionalText(1000),
  recountedAt: z.string(),
  expectedPreviousQuantity: z.coerce.number().int().min(0).optional(),
  idempotencyKey
});

export async function recordCohortRecount(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record cohort recounts.");
  const data = recountInput.parse(input);
  const recountedAt = parseDate(data.recountedAt, "recountedAt");

  try {
    return await withSerializable(async (tx) => {
      const scope = await resolveScope(tx, { unitId: data.unitId, cycleId: data.cycleId, cohortId: data.cohortId });
      await assertDivisionAccess(actor, scope.unit.divisionId, "WRITE");
      const cohort = requireFound(scope.cohort, "Cohort not found.");

      if (data.idempotencyKey) {
        const existing = await tx.aquacultureCohortRecount.findUnique({ where: { idempotencyKey: data.idempotencyKey } });
        if (existing) {
          assertIdempotencyReplayMatches(existing as unknown as Record<string, unknown>, {
            cohortId: cohort.id,
            resultingQuantity: data.resultingQuantity,
            method: data.method,
            methodDetails: data.methodDetails ?? null,
            reason: data.reason ?? null,
            recountedAt
          }, "cohort recount");
          return existing;
        }
      }

      const previousQuantity = cohort.currentQuantity;
      if (data.expectedPreviousQuantity !== undefined && data.expectedPreviousQuantity !== previousQuantity) {
        throw new ApiError(409, "The cohort stock changed since the form was opened. Reload and try again.");
      }
      const difference = data.resultingQuantity - previousQuantity;

      const changed = await tx.fishCohort.updateMany({
        where: { id: cohort.id, currentQuantity: previousQuantity },
        data: { currentQuantity: data.resultingQuantity }
      });
      if (changed.count !== 1) throw new ApiError(409, "The cohort stock changed while saving. Please retry.");

      const recount = await tx.aquacultureCohortRecount.create({
        data: {
          cohortId: cohort.id,
          previousQuantity,
          resultingQuantity: data.resultingQuantity,
          difference,
          method: data.method,
          methodDetails: data.methodDetails,
          reason: data.reason,
          recountedAt,
          recordedById: actor.id,
          idempotencyKey: data.idempotencyKey
        }
      });

      await recordAudit(
        {
          actorId: actor.id,
          action: "aqua.recount.record",
          entityType: "AquacultureCohortRecount",
          entityId: recount.id,
          divisionId: scope.unit.divisionId,
          context: {
            cohortId: cohort.id,
            previousQuantity,
            resultingQuantity: data.resultingQuantity,
            difference,
            method: data.method
          }
        },
        tx
      );
      return recount;
    });
  } catch (error) {
    if (data.idempotencyKey && isUniqueViolation(error)) {
      const existing = await prisma.aquacultureCohortRecount.findUnique({ where: { idempotencyKey: data.idempotencyKey } });
      if (existing) {
        assertIdempotencyReplayMatches(existing as unknown as Record<string, unknown>, {
          cohortId: data.cohortId,
          resultingQuantity: data.resultingQuantity,
          method: data.method,
          methodDetails: data.methodDetails ?? null,
          reason: data.reason ?? null,
          recountedAt
        }, "cohort recount");
        return existing;
      }
    }
    throw error;
  }
}

// --- Mortality inspections ------------------------------------------------

export const inspectionInput = z.object({
  unitId: z.string().min(1),
  cycleId: z.string().optional(),
  cohortId: z.string().optional(),
  inspectedAt: z.string(),
  mortalityCount: z.coerce.number().int().min(0).max(1_000_000_000),
  notes: optionalText(2000),
  idempotencyKey
});

export async function recordInspection(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record mortality inspections.");
  const data = inspectionInput.parse(input);
  const inspectedAt = parseDate(data.inspectedAt, "inspectedAt");

  try {
    return await withSerializable(async (tx) => {
      const scope = await resolveScope(tx, { unitId: data.unitId, cycleId: data.cycleId, cohortId: data.cohortId });
      await assertDivisionAccess(actor, scope.unit.divisionId, "WRITE");

      if (data.idempotencyKey) {
        const existing = await tx.aquacultureInspection.findUnique({
          where: { idempotencyKey: data.idempotencyKey },
          include: { mortalities: true }
        });
        if (existing) {
          assertIdempotencyReplayMatches(existing as unknown as Record<string, unknown>, {
            unitId: scope.unit.id,
            cycleId: scope.cycleId,
            cohortId: scope.cohort?.id ?? null,
            inspectedAt,
            mortalityCount: data.mortalityCount,
            notes: data.notes ?? null
          }, "mortality inspection");
          return existing;
        }
      }

      if (data.mortalityCount > 0 && !scope.cohort) {
        throw new ApiError(400, "Select the cohort that lost fish so its stock can be reduced.");
      }
      if (data.mortalityCount > 0 && scope.cohort && data.mortalityCount > scope.cohort.currentQuantity) {
        throw new ApiError(400, "Mortality cannot exceed the recorded stock in this cohort.");
      }

      const inspection = await tx.aquacultureInspection.create({
        data: {
          unitId: scope.unit.id,
          cycleId: scope.cycleId,
          cohortId: scope.cohort?.id ?? null,
          inspectedAt,
          mortalityCount: data.mortalityCount,
          notes: data.notes,
          recordedById: actor.id,
          idempotencyKey: data.idempotencyKey
        }
      });

      if (data.mortalityCount > 0 && scope.cohort) {
        const previousQuantity = scope.cohort.currentQuantity;
        const changed = await tx.fishCohort.updateMany({
          where: { id: scope.cohort.id, currentQuantity: previousQuantity },
          data: { currentQuantity: previousQuantity - data.mortalityCount }
        });
        if (changed.count !== 1) throw new ApiError(409, "The cohort stock changed while saving. Please retry.");
        const mortality = await tx.mortalityRecord.create({
          data: {
            cohortId: scope.cohort.id,
            inspectionId: inspection.id,
            quantity: data.mortalityCount,
            occurredAt: inspectedAt,
            recordedById: actor.id
          }
        });
        await recordAudit(
          {
            actorId: actor.id,
            action: "aqua.mortality.record",
            entityType: "MortalityRecord",
            entityId: mortality.id,
            divisionId: scope.unit.divisionId,
            context: { cohortId: scope.cohort.id, quantity: data.mortalityCount, inspectionId: inspection.id }
          },
          tx
        );
      }

      await recordAudit(
        {
          actorId: actor.id,
          action: "aqua.inspection.record",
          entityType: "AquacultureInspection",
          entityId: inspection.id,
          divisionId: scope.unit.divisionId,
          context: { mortalityCount: data.mortalityCount, cohortId: scope.cohort?.id ?? null }
        },
        tx
      );

      return tx.aquacultureInspection.findUniqueOrThrow({ where: { id: inspection.id }, include: { mortalities: true } });
    });
  } catch (error) {
    if (data.idempotencyKey && isUniqueViolation(error)) {
      const existing = await prisma.aquacultureInspection.findUnique({
        where: { idempotencyKey: data.idempotencyKey },
        include: { mortalities: true }
      });
      if (existing) {
        assertIdempotencyReplayMatches(existing as unknown as Record<string, unknown>, {
          unitId: data.unitId,
          cycleId: data.cycleId ?? (data.cohortId ? existing.cycleId : null),
          cohortId: data.cohortId ?? null,
          inspectedAt,
          mortalityCount: data.mortalityCount,
          notes: data.notes ?? null
        }, "mortality inspection");
        return existing;
      }
    }
    throw error;
  }
}

// --- Individual feeding events --------------------------------------------

export const feedingInput = z.object({
  unitId: z.string().min(1),
  cycleId: z.string().optional(),
  cohortId: z.string().optional(),
  fedAt: z.string(),
  feedType: z.string().trim().min(1).max(120),
  quantity: z.coerce.number().min(0).max(1_000_000_000).optional(),
  quantityUnit: z.string().trim().min(1).max(20),
  status: z.enum(["FED", "PARTIAL", "NOT_FED"]),
  reason: optionalText(1000),
  notes: optionalText(2000),
  idempotencyKey
});

export async function recordFeedingEvent(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record feeding events.");
  const data = feedingInput.parse(input);
  const fedAt = parseDate(data.fedAt, "fedAt");
  const quantity = data.quantity ?? 0;

  if (data.status !== "NOT_FED" && quantity <= 0) {
    throw new ApiError(400, "Record how much feed was actually supplied.");
  }
  if (data.status === "NOT_FED") {
    if (quantity !== 0) throw new ApiError(400, "A not-fed event must record zero feed supplied.");
    if (!data.reason) throw new ApiError(400, "Record why the fish were not fed.");
  }

  try {
    return await withSerializable(async (tx) => {
      const scope = await resolveScope(tx, { unitId: data.unitId, cycleId: data.cycleId, cohortId: data.cohortId });
      await assertDivisionAccess(actor, scope.unit.divisionId, "WRITE");

      if (data.idempotencyKey) {
        const existing = await tx.aquacultureFeedingEvent.findUnique({ where: { idempotencyKey: data.idempotencyKey } });
        if (existing) {
          assertIdempotencyReplayMatches(existing as unknown as Record<string, unknown>, {
            unitId: scope.unit.id,
            cycleId: scope.cycleId,
            cohortId: scope.cohort?.id ?? null,
            fedAt,
            feedType: data.feedType,
            quantity,
            quantityUnit: data.quantityUnit,
            status: data.status,
            reason: data.reason ?? null,
            notes: data.notes ?? null
          }, "feeding event");
          return existing;
        }
      }

      const event = await tx.aquacultureFeedingEvent.create({
        data: {
          unitId: scope.unit.id,
          cycleId: scope.cycleId,
          cohortId: scope.cohort?.id ?? null,
          fedAt,
          feedType: data.feedType,
          quantity,
          quantityUnit: data.quantityUnit,
          status: data.status,
          reason: data.reason,
          notes: data.notes,
          recordedById: actor.id,
          idempotencyKey: data.idempotencyKey
        }
      });

      await recordAudit(
        {
          actorId: actor.id,
          action: "aqua.feeding.record",
          entityType: "AquacultureFeedingEvent",
          entityId: event.id,
          divisionId: scope.unit.divisionId,
          context: {
            cohortId: scope.cohort?.id ?? null,
            status: data.status,
            quantity,
            quantityUnit: data.quantityUnit
          }
        },
        tx
      );
      return event;
    });
  } catch (error) {
    if (data.idempotencyKey && isUniqueViolation(error)) {
      const existing = await prisma.aquacultureFeedingEvent.findUnique({ where: { idempotencyKey: data.idempotencyKey } });
      if (existing) {
        assertIdempotencyReplayMatches(existing as unknown as Record<string, unknown>, {
          unitId: data.unitId,
          cycleId: data.cycleId ?? (data.cohortId ? existing.cycleId : null),
          cohortId: data.cohortId ?? null,
          fedAt,
          feedType: data.feedType,
          quantity,
          quantityUnit: data.quantityUnit,
          status: data.status,
          reason: data.reason ?? null,
          notes: data.notes ?? null
        }, "feeding event");
        return existing;
      }
    }
    throw error;
  }
}

// --- Treatments ------------------------------------------------------------

export const treatmentInput = z.object({
  unitId: z.string().min(1),
  cycleId: z.string().optional(),
  cohortId: z.string().optional(),
  incidentId: z.string().optional(),
  name: z.string().trim().min(1).max(120),
  activeIngredient: optionalText(120),
  doseAmount: z.coerce.number().positive().max(1_000_000).optional(),
  doseUnit: optionalText(20),
  concentration: z.coerce.number().positive().max(1_000_000).optional(),
  concentrationUnit: optionalText(20),
  applicationMethod: optionalText(120),
  startedAt: z.string(),
  endedAt: z.string().optional(),
  withdrawalDays: z.coerce.number().int().min(0).max(3650).optional(),
  withdrawalUntil: z.string().optional(),
  reason: z.string().trim().min(1).max(2000),
  notes: optionalText(2000),
  idempotencyKey
});

export async function recordTreatment(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record treatments.");
  const data = treatmentInput.parse(input);
  const startedAt = parseDate(data.startedAt, "startedAt");
  const endedAt = data.endedAt ? parseDate(data.endedAt, "endedAt") : null;
  const withdrawalUntil = data.withdrawalUntil ? parseDate(data.withdrawalUntil, "withdrawalUntil") : null;

  if (endedAt && endedAt.getTime() < startedAt.getTime()) {
    throw new ApiError(400, "The treatment cannot end before it started.");
  }
  if ((data.doseAmount === undefined) !== (data.doseUnit === undefined)) {
    throw new ApiError(400, "Record the dose and its unit together.");
  }
  if ((data.concentration === undefined) !== (data.concentrationUnit === undefined)) {
    throw new ApiError(400, "Record the concentration and its unit together.");
  }

  try {
    return await withSerializable(async (tx) => {
      const scope = await resolveScope(tx, { unitId: data.unitId, cycleId: data.cycleId, cohortId: data.cohortId });
      await assertDivisionAccess(actor, scope.unit.divisionId, "WRITE");

      if (data.incidentId) {
        const incident = requireFound(
          await tx.aquacultureIncident.findUnique({ where: { id: data.incidentId } }),
          "Incident not found."
        );
        if (incident.unitId !== scope.unit.id) throw new ApiError(400, "The incident belongs to another unit.");
        if (incident.cycleId && scope.cycleId && incident.cycleId !== scope.cycleId) {
          throw new ApiError(400, "The incident belongs to another cycle.");
        }
        if (incident.cohortId && scope.cohort && incident.cohortId !== scope.cohort.id) {
          throw new ApiError(400, "The incident belongs to another cohort.");
        }
      }

      if (data.idempotencyKey) {
        const existing = await tx.aquacultureTreatment.findUnique({ where: { idempotencyKey: data.idempotencyKey } });
        if (existing) {
          assertIdempotencyReplayMatches(existing as unknown as Record<string, unknown>, {
            unitId: scope.unit.id,
            cycleId: scope.cycleId,
            cohortId: scope.cohort?.id ?? null,
            incidentId: data.incidentId ?? null,
            name: data.name,
            activeIngredient: data.activeIngredient ?? null,
            doseAmount: data.doseAmount ?? null,
            doseUnit: data.doseUnit ?? null,
            concentration: data.concentration ?? null,
            concentrationUnit: data.concentrationUnit ?? null,
            applicationMethod: data.applicationMethod ?? null,
            startedAt,
            endedAt,
            withdrawalDays: data.withdrawalDays ?? null,
            withdrawalUntil,
            reason: data.reason,
            notes: data.notes ?? null
          }, "treatment");
          return existing;
        }
      }

      const treatment = await tx.aquacultureTreatment.create({
        data: {
          unitId: scope.unit.id,
          cycleId: scope.cycleId,
          cohortId: scope.cohort?.id ?? null,
          incidentId: data.incidentId ?? null,
          name: data.name,
          activeIngredient: data.activeIngredient,
          doseAmount: data.doseAmount,
          doseUnit: data.doseUnit,
          concentration: data.concentration,
          concentrationUnit: data.concentrationUnit,
          applicationMethod: data.applicationMethod,
          startedAt,
          endedAt,
          withdrawalDays: data.withdrawalDays,
          withdrawalUntil,
          reason: data.reason,
          notes: data.notes,
          recordedById: actor.id,
          idempotencyKey: data.idempotencyKey
        }
      });

      await recordAudit(
        {
          actorId: actor.id,
          action: "aqua.treatment.record",
          entityType: "AquacultureTreatment",
          entityId: treatment.id,
          divisionId: scope.unit.divisionId,
          context: {
            cohortId: scope.cohort?.id ?? null,
            incidentId: data.incidentId ?? null,
            name: data.name
          }
        },
        tx
      );
      return treatment;
    });
  } catch (error) {
    if (data.idempotencyKey && isUniqueViolation(error)) {
      const existing = await prisma.aquacultureTreatment.findUnique({ where: { idempotencyKey: data.idempotencyKey } });
      if (existing) {
        assertIdempotencyReplayMatches(existing as unknown as Record<string, unknown>, {
          unitId: data.unitId,
          cycleId: data.cycleId ?? (data.cohortId ? existing.cycleId : null),
          cohortId: data.cohortId ?? null,
          incidentId: data.incidentId ?? null,
          name: data.name,
          activeIngredient: data.activeIngredient ?? null,
          doseAmount: data.doseAmount ?? null,
          doseUnit: data.doseUnit ?? null,
          concentration: data.concentration ?? null,
          concentrationUnit: data.concentrationUnit ?? null,
          applicationMethod: data.applicationMethod ?? null,
          startedAt,
          endedAt,
          withdrawalDays: data.withdrawalDays ?? null,
          withdrawalUntil,
          reason: data.reason,
          notes: data.notes ?? null
        }, "treatment");
        return existing;
      }
    }
    throw error;
  }
}

// --- Incidents and evidence ------------------------------------------------

export const incidentInput = z.object({
  unitId: z.string().min(1),
  cycleId: z.string().optional(),
  cohortId: z.string().optional(),
  type: incidentTypeEnum,
  startedAt: z.string(),
  description: z.string().trim().min(1).max(2000)
});

export async function createIncident(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record incidents.");
  const data = incidentInput.parse(input);
  const scope = await resolveScope(prisma, { unitId: data.unitId, cycleId: data.cycleId, cohortId: data.cohortId });
  await assertDivisionAccess(actor, scope.unit.divisionId, "WRITE");
  return withAudit(
    (tx) =>
      tx.aquacultureIncident.create({
        data: {
          unitId: scope.unit.id,
          cycleId: scope.cycleId,
          cohortId: scope.cohort?.id ?? null,
          type: data.type,
          startedAt: parseDate(data.startedAt, "startedAt"),
          description: data.description,
          reportedById: actor.id
        }
      }),
    (incident) => ({
      actorId: actor.id,
      action: "aqua.incident.open",
      entityType: "AquacultureIncident",
      entityId: incident.id,
      divisionId: scope.unit.divisionId,
      context: { type: incident.type, cohortId: incident.cohortId }
    })
  );
}

export async function getIncident(actor: Actor, incidentId: string) {
  const incident = requireFound(
    await prisma.aquacultureIncident.findUnique({
      where: { id: incidentId },
      include: {
        unit: { select: { id: true, name: true, divisionId: true } },
        cohort: { select: { id: true, label: true } },
        cycle: { select: { id: true, name: true } },
        evidence: true,
        treatments: true
      }
    }),
    "Incident not found."
  );
  await assertDivisionAccess(actor, incident.unit.divisionId, "READ");
  return incident;
}

export const incidentUpdateInput = z.object({
  status: z.enum(["OPEN", "MONITORING", "RESOLVED"]),
  resolutionNotes: z.string().trim().max(2000).optional(),
  resolvedAt: z.string().optional()
});

export async function updateIncident(actor: Actor, incidentId: string, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to change incidents.");
  const data = incidentUpdateInput.parse(input);
  const incident = requireFound(
    await prisma.aquacultureIncident.findUnique({ where: { id: incidentId }, include: { unit: true } }),
    "Incident not found."
  );
  await assertDivisionAccess(actor, incident.unit.divisionId, "WRITE");
  if (data.status === "RESOLVED" && !data.resolutionNotes && !incident.resolutionNotes) {
    throw new ApiError(400, "Record what was done to resolve the incident.");
  }
  return withAudit(
    (tx) =>
      tx.aquacultureIncident.update({
        where: { id: incident.id },
        data: {
          status: data.status,
          resolutionNotes: data.resolutionNotes ?? incident.resolutionNotes,
          resolvedAt:
            data.status === "RESOLVED"
              ? data.resolvedAt
                ? parseDate(data.resolvedAt, "resolvedAt")
                : incident.resolvedAt ?? new Date()
              : null
        }
      }),
    (updated) => ({
      actorId: actor.id,
      action: "aqua.incident.update",
      entityType: "AquacultureIncident",
      entityId: updated.id,
      divisionId: incident.unit.divisionId,
      context: { status: updated.status }
    })
  );
}

export async function recordIncidentEvidence(actor: Actor, incidentId: string, file: File | null) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to attach incident evidence.");
  const incident = requireFound(
    await prisma.aquacultureIncident.findUnique({ where: { id: incidentId }, include: { unit: true } }),
    "Incident not found."
  );
  await assertDivisionAccess(actor, incident.unit.divisionId, "WRITE");

  const media = await createMedia(actor, file, incident.unit.divisionId);
  try {
    return await withSerializable(async (tx) => {
      const current = requireFound(
        await tx.aquacultureIncident.findUnique({ where: { id: incidentId }, include: { unit: true, evidence: true } }),
        "Incident not found."
      );
      if (current.evidence.some((item) => item.id === media.id)) return current;
      const updated = await tx.aquacultureIncident.update({
        where: { id: incidentId },
        data: { evidence: { connect: { id: media.id } } },
        include: { evidence: true }
      });
      await recordAudit(
        {
          actorId: actor.id,
          action: "aqua.incident.evidence.attach",
          entityType: "AquacultureIncident",
          entityId: incidentId,
          divisionId: current.unit.divisionId,
          context: { mediaId: media.id, mimeType: media.mimeType, size: media.size }
        },
        tx
      );
      return updated;
    });
  } catch (error) {
    await discardMedia(actor, media.id).catch(() => undefined);
    throw error;
  }
}

export async function listIncidents(actor: Actor, filter: { unitId?: string; status?: string } = {}) {
  if (filter.unitId) {
    const unit = requireFound(await prisma.aquacultureUnit.findUnique({ where: { id: filter.unitId } }), "Unit not found.");
    await assertDivisionAccess(actor, unit.divisionId, "READ");
  }
  const ids = await visibleDivisionIds(actor);
  return prisma.aquacultureIncident.findMany({
    where: {
      ...(filter.unitId ? { unitId: filter.unitId } : ids === null ? {} : { unit: { divisionId: { in: ids } } }),
      ...(filter.status ? { status: filter.status as never } : {})
    },
    orderBy: { startedAt: "desc" },
    take: 100,
    include: {
      unit: { select: { id: true, name: true, divisionId: true } },
      cohort: { select: { id: true, label: true } },
      evidence: true
    }
  });
}

// --- History --------------------------------------------------------------

type HistoryFilter = { divisionId?: string; unitId?: string; cohortId?: string; limit?: number };

async function assertHistoryRead(actor: Actor, filter: HistoryFilter) {
  if (filter.divisionId) await assertDivisionAccess(actor, filter.divisionId, "READ");
  if (filter.unitId) {
    const unit = requireFound(await prisma.aquacultureUnit.findUnique({ where: { id: filter.unitId } }), "Unit not found.");
    await assertDivisionAccess(actor, unit.divisionId, "READ");
  }
  if (filter.cohortId) {
    const cohort = requireFound(
      await prisma.fishCohort.findUnique({ where: { id: filter.cohortId }, include: { cycle: { include: { unit: true } } } }),
      "Cohort not found."
    );
    await assertDivisionAccess(actor, cohort.cycle.unit.divisionId, "READ");
  }
}

function historyTake(limit?: number) {
  return Math.min(Math.max(limit ?? 100, 1), 500);
}

export async function listRecounts(actor: Actor, filter: HistoryFilter = {}) {
  await assertHistoryRead(actor, filter);
  const ids = await visibleDivisionIds(actor);
  return prisma.aquacultureCohortRecount.findMany({
    where: {
      ...(filter.cohortId ? { cohortId: filter.cohortId } : {}),
      cohort: { cycle: { unit: scopeUnitWhere(ids, filter) } }
    },
    orderBy: { recountedAt: "desc" },
    take: historyTake(filter.limit),
    include: {
      cohort: {
        select: { id: true, label: true, cycle: { select: { name: true, unit: { select: { name: true } } } } }
      }
    }
  });
}

export async function listInspections(actor: Actor, filter: HistoryFilter = {}) {
  await assertHistoryRead(actor, filter);
  const ids = await visibleDivisionIds(actor);
  return prisma.aquacultureInspection.findMany({
    where: {
      ...(filter.cohortId ? { cohortId: filter.cohortId } : {}),
      unit: scopeUnitWhere(ids, filter)
    },
    orderBy: { inspectedAt: "desc" },
    take: historyTake(filter.limit),
    include: {
      unit: { select: { id: true, name: true } },
      cohort: { select: { id: true, label: true } },
      mortalities: true
    }
  });
}

export async function listFeedingEvents(actor: Actor, filter: HistoryFilter = {}) {
  await assertHistoryRead(actor, filter);
  const ids = await visibleDivisionIds(actor);
  return prisma.aquacultureFeedingEvent.findMany({
    where: {
      ...(filter.cohortId ? { cohortId: filter.cohortId } : {}),
      unit: scopeUnitWhere(ids, filter)
    },
    orderBy: { fedAt: "desc" },
    take: historyTake(filter.limit),
    include: {
      unit: { select: { id: true, name: true } },
      cohort: { select: { id: true, label: true } }
    }
  });
}

export async function listTreatments(actor: Actor, filter: HistoryFilter = {}) {
  await assertHistoryRead(actor, filter);
  const ids = await visibleDivisionIds(actor);
  return prisma.aquacultureTreatment.findMany({
    where: {
      ...(filter.cohortId ? { cohortId: filter.cohortId } : {}),
      unit: scopeUnitWhere(ids, filter)
    },
    orderBy: { startedAt: "desc" },
    take: historyTake(filter.limit),
    include: {
      unit: { select: { id: true, name: true } },
      cohort: { select: { id: true, label: true } },
      incident: { select: { id: true, type: true } }
    }
  });
}

export async function listObservations(actor: Actor, filter: HistoryFilter = {}) {
  await assertHistoryRead(actor, filter);
  const ids = await visibleDivisionIds(actor);
  return prisma.aquacultureObservation.findMany({
    where: {
      ...(filter.cohortId ? { cohortId: filter.cohortId } : {}),
      unit: scopeUnitWhere(ids, filter)
    },
    orderBy: { observedAt: "desc" },
    take: historyTake(filter.limit),
    include: {
      unit: { select: { id: true, name: true } },
      cohort: { select: { id: true, label: true } }
    }
  });
}

export async function getUnitDetail(actor: Actor, unitId: string) {
  const unit = await prisma.aquacultureUnit.findUnique({
    where: { id: unitId },
    include: {
      division: { select: { id: true, name: true } },
      location: true,
      cycles: {
        orderBy: { startedAt: "desc" },
        include: { cohorts: { orderBy: { stockedAt: "asc" } } }
      },
      incidents: {
        orderBy: { startedAt: "desc" },
        take: 50,
        include: { cohort: { select: { id: true, label: true } }, evidence: true }
      }
    }
  });
  const found = requireFound(unit, "Unit not found.");
  await assertDivisionAccess(actor, found.divisionId, "READ");
  return found;
}

export async function getCohortDetail(actor: Actor, cohortId: string) {
  const cohort = await prisma.fishCohort.findUnique({
    where: { id: cohortId },
    include: {
      cycle: { include: { unit: { include: { division: { select: { id: true, name: true } } } } } },
      mortality: { orderBy: { occurredAt: "desc" }, take: 50 },
      recounts: { orderBy: { recountedAt: "desc" }, take: 50 },
      inspections: { orderBy: { inspectedAt: "desc" }, take: 50 },
      feedingEvents: { orderBy: { fedAt: "desc" }, take: 50 },
      treatments: { orderBy: { startedAt: "desc" }, take: 50, include: { incident: { select: { id: true, type: true } } } },
      incidents: { orderBy: { startedAt: "desc" }, take: 50, include: { evidence: true } },
      orderItems: { include: { order: { select: { id: true, orderNumber: true, status: true } } } }
    }
  });
  const found = requireFound(cohort, "Cohort not found.");
  await assertDivisionAccess(actor, found.cycle.unit.divisionId, "READ");
  return found;
}

export type FeedingTotal = { date: string; unit: string; quantity: number };

/** Daily feed totals derived from individual events; quantities stay separated by unit. */
export function summariseFeedingByDay(
  events: { fedAt: Date | string; quantity: number | string | Prisma.Decimal; quantityUnit: string }[]
): FeedingTotal[] {
  const totals = new Map<string, FeedingTotal>();
  for (const event of events) {
    const date = (typeof event.fedAt === "string" ? new Date(event.fedAt) : event.fedAt).toISOString().slice(0, 10);
    const key = `${date}|${event.quantityUnit}`;
    const amount = Number(event.quantity);
    const row = totals.get(key) ?? { date, unit: event.quantityUnit, quantity: 0 };
    row.quantity += Number.isFinite(amount) ? amount : 0;
    totals.set(key, row);
  }
  return [...totals.values()]
    .map((row) => ({ ...row, quantity: Math.round(row.quantity * 1000) / 1000 }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.unit.localeCompare(b.unit)));
}
