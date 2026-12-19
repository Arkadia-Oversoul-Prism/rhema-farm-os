import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { recordAudit, withAudit } from "../audit";
import { actorOrgId, assertDivisionAccess, divisionScope, visibleDivisionIds } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { requireFound, withSerializable } from "./common";
import { parseDate } from "../http";

const unitTypeEnum = z.enum(["TANK", "POND", "HATCHERY"]);
const incidentTypeEnum = z.enum(["WATER_OUTAGE", "POWER_OUTAGE", "PUMP_FAILURE", "WATER_QUALITY", "DISEASE", "EQUIPMENT", "OTHER"]);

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

export async function listUnits(actor: Actor, divisionId?: string) {
  if (divisionId) await assertDivisionAccess(actor, divisionId, "READ");
  const ids = await visibleDivisionIds(actor);
  const units = await prisma.aquacultureUnit.findMany({
    where: divisionId ? { divisionId } : divisionScope(ids),
    orderBy: { name: "asc" },
    include: {
      division: { select: { id: true, name: true } },
      cycles: { where: { status: "ACTIVE" }, include: { cohorts: true } },
      incidents: { where: { status: { not: "RESOLVED" } }, orderBy: { startedAt: "desc" } }
    }
  });
  const visibleLocations = await visibleLocationIds(
    actor,
    [...new Set(units.map((unit) => unit.locationId).filter((id): id is string => Boolean(id)))]
  );
  const cycles = await cycleUnitMap(
    [...new Set(units.flatMap((unit) => unit.incidents.map((incident) => incident.cycleId)).filter((id): id is string => Boolean(id)))]
  );
  return units.map((unit) => ({
    ...unit,
    locationId: unit.locationId && visibleLocations.has(unit.locationId) ? unit.locationId : null,
    incidents: unit.incidents.map((incident) => ({
      ...incident,
      cycleId: incident.cycleId && cycles.get(incident.cycleId) === unit.id ? incident.cycleId : null
    }))
  }));
}

async function loadUnitForWrite(actor: Actor, unitId: string) {
  const unit = requireFound(await prisma.aquacultureUnit.findUnique({ where: { id: unitId } }), "Unit not found.");
  await assertDivisionAccess(actor, unit.divisionId, "WRITE");
  return unit;
}

export async function visibleLocationIds(actor: Actor, locationIds: string[]): Promise<Set<string>> {
  if (locationIds.length === 0) return new Set();
  const ids = await visibleDivisionIds(actor);
  const locations = await prisma.location.findMany({
    where: {
      id: { in: locationIds },
      division: { orgId: await actorOrgId(actor) },
      ...(ids === null ? {} : { divisionId: { in: ids } })
    },
    select: { id: true }
  });
  return new Set(locations.map((location) => location.id));
}

export async function cycleUnitMap(cycleIds: string[]): Promise<Map<string, string>> {
  if (cycleIds.length === 0) return new Map();
  const cycles = await prisma.aquacultureCycle.findMany({
    where: { id: { in: cycleIds } },
    select: { id: true, unitId: true }
  });
  return new Map(cycles.map((cycle) => [cycle.id, cycle.unitId]));
}

export async function cohortUnitMap(cohortIds: string[]): Promise<Map<string, string>> {
  if (cohortIds.length === 0) return new Map();
  const cohorts = await prisma.fishCohort.findMany({
    where: { id: { in: cohortIds } },
    select: { id: true, cycle: { select: { unitId: true } } }
  });
  return new Map(cohorts.map((cohort) => [cohort.id, cohort.cycle.unitId]));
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
  const cycles = await prisma.aquacultureCycle.findMany({
    where: unitId
      ? { unitId }
      : ids === null
        ? {}
        : { unit: { divisionId: { in: ids } } },
    orderBy: { startedAt: "desc" },
    include: {
      unit: { select: { id: true, name: true, type: true, divisionId: true, locationId: true } },
      cohorts: true,
      incidents: { where: { status: { not: "RESOLVED" } } }
    }
  });
  const visibleLocations = await visibleLocationIds(
    actor,
    [...new Set(cycles.map((cycle) => cycle.unit.locationId).filter((id): id is string => Boolean(id)))]
  );
  return cycles.map((cycle) => ({
    ...cycle,
    unit: {
      ...cycle.unit,
      locationId: cycle.unit.locationId && visibleLocations.has(cycle.unit.locationId) ? cycle.unit.locationId : null
    },
    incidents: cycle.incidents.map((incident) => ({
      ...incident,
      cycleId: incident.cycleId === cycle.id ? incident.cycleId : null
    }))
  }));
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
  const unit = await loadUnitForWrite(actor, data.unitId);

  if (data.cycleId) {
    const cycle = requireFound(await prisma.aquacultureCycle.findUnique({ where: { id: data.cycleId } }), "Cycle not found.");
    if (cycle.unitId !== unit.id) throw new ApiError(400, "The cycle belongs to another unit.");
  }
  if (data.cohortId) {
    const cohort = requireFound(await prisma.fishCohort.findUnique({ where: { id: data.cohortId }, include: { cycle: true } }), "Cohort not found.");
    if (cohort.cycle.unitId !== unit.id) throw new ApiError(400, "The cohort belongs to another unit.");
  }

  return withAudit(
    (tx) =>
      tx.aquacultureObservation.create({
        data: {
          unitId: unit.id,
          cycleId: data.cycleId,
          cohortId: data.cohortId,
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
      divisionId: unit.divisionId,
      context: { kind: observation.kind, pumpRunning: data.pumpRunning ?? null, powerAvailable: data.powerAvailable ?? null }
    })
  );
}

export const mortalityInput = z.object({
  cohortId: z.string().min(1),
  quantity: z.coerce.number().int().positive(),
  occurredAt: z.string(),
  cause: z.string().trim().max(500).optional()
});

export async function recordMortality(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record mortality.");
  const data = mortalityInput.parse(input);

  const record = await withSerializable(async (tx) => {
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
    await tx.fishCohort.update({
      where: { id: cohort.id },
      data: { currentQuantity: cohort.currentQuantity - data.quantity }
    });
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

  return record;
}

export const incidentInput = z.object({
  unitId: z.string().min(1),
  cycleId: z.string().optional(),
  type: incidentTypeEnum,
  startedAt: z.string(),
  description: z.string().trim().min(1).max(2000)
});

export async function createIncident(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record incidents.");
  const data = incidentInput.parse(input);
  const unit = await loadUnitForWrite(actor, data.unitId);
  if (data.cycleId) {
    const cycle = requireFound(await prisma.aquacultureCycle.findUnique({ where: { id: data.cycleId } }), "Cycle not found.");
    if (cycle.unitId !== unit.id) throw new ApiError(400, "The cycle belongs to another unit.");
  }
  return withAudit(
    (tx) =>
      tx.aquacultureIncident.create({
        data: {
          unitId: unit.id,
          cycleId: data.cycleId,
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
      divisionId: unit.divisionId,
      context: { type: incident.type }
    })
  );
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

export async function listIncidents(actor: Actor, filter: { unitId?: string; status?: string } = {}) {
  if (filter.unitId) {
    const unit = requireFound(await prisma.aquacultureUnit.findUnique({ where: { id: filter.unitId } }), "Unit not found.");
    await assertDivisionAccess(actor, unit.divisionId, "READ");
  }
  const ids = await visibleDivisionIds(actor);
  const incidents = await prisma.aquacultureIncident.findMany({
    where: {
      ...(filter.unitId ? { unitId: filter.unitId } : ids === null ? {} : { unit: { divisionId: { in: ids } } }),
      ...(filter.status ? { status: filter.status as never } : {})
    },
    orderBy: { startedAt: "desc" },
    take: 100,
    include: { unit: { select: { id: true, name: true, divisionId: true, locationId: true } } }
  });
  const visibleLocations = await visibleLocationIds(
    actor,
    [...new Set(incidents.map((incident) => incident.unit.locationId).filter((id): id is string => Boolean(id)))]
  );
  const cycles = await cycleUnitMap(
    [...new Set(incidents.map((incident) => incident.cycleId).filter((id): id is string => Boolean(id)))]
  );
  return incidents.map((incident) => ({
    ...incident,
    cycleId: incident.cycleId && cycles.get(incident.cycleId) === incident.unitId ? incident.cycleId : null,
    unit: {
      ...incident.unit,
      locationId: incident.unit.locationId && visibleLocations.has(incident.unit.locationId) ? incident.unit.locationId : null
    }
  }));
}
