import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { withAudit } from "../audit";
import { assertDivisionAccess, visibleDivisionIds } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { parseDate } from "../http";
import { requireFound } from "./common";
import { summariseFacilityExtent, type FacilityExtentRow } from "../facility-metrics";
import {
  assertCapacityPair as assertCapacityPairRule,
  facilityInput,
  facilityUpdateInput,
  maintenanceDecisionInput,
  maintenanceInput
} from "../facility-validation";

/** A record still on the site. Sold and dead animals are history, not occupancy. */
const OCCUPYING_ANIMAL_STATUSES = ["AVAILABLE", "RESERVED", "BREEDING", "GROWER", "QUARANTINE"] as const;

async function requireWriteAccess(actor: Actor, divisionId: string): Promise<void> {
  if (!hasCapability(actor, "ops:write")) {
    throw new ApiError(403, "Only operations roles can change the facility register.");
  }
  await assertDivisionAccess(actor, divisionId, "WRITE");
}

async function resolveFacility(actor: Actor, facilityId: string, level: "READ" | "WRITE") {
  const facility = requireFound(await prisma.location.findUnique({ where: { id: facilityId } }), "Facility not found.");
  if (level === "WRITE") {
    await requireWriteAccess(actor, facility.divisionId);
  } else {
    await assertDivisionAccess(actor, facility.divisionId, "READ");
  }
  return facility;
}

/**
 * A parent must exist, live in the same division and not turn the hierarchy into
 * a loop. Both directions are checked because a cycle can also already exist.
 */
async function resolveParent(divisionId: string, facilityId: string | null, parentId: string) {
  if (facilityId !== null && parentId === facilityId) {
    throw new ApiError(400, "A facility cannot be its own parent.");
  }
  const parent = requireFound(await prisma.location.findUnique({ where: { id: parentId } }), "Parent facility not found.");
  if (parent.divisionId !== divisionId) {
    throw new ApiError(400, "A parent facility must belong to the same division.");
  }
  const seen = new Set<string>([parent.id]);
  let cursor: { id: string; parentId: string | null } = parent;
  while (cursor.parentId) {
    if (facilityId !== null && cursor.parentId === facilityId) {
      throw new ApiError(400, "That parent would create a loop in the facility hierarchy.");
    }
    if (seen.has(cursor.parentId)) {
      throw new ApiError(409, "The facility hierarchy is already circular; repair it before adding another level.");
    }
    seen.add(cursor.parentId);
    cursor = requireFound(
      await prisma.location.findUnique({
        where: { id: cursor.parentId },
        select: { id: true, parentId: true }
      }),
      "Parent facility not found."
    );
  }
  return parent;
}

function assertCapacityPair(nominalCapacity: number | null | undefined, capacityUnit: string | null | undefined): void {
  try {
    assertCapacityPairRule(nominalCapacity, capacityUnit);
  } catch (error) {
    if (error instanceof Error && error.message === "CAPACITY_UNIT_REQUIRED") {
      throw new ApiError(400, "State the unit for a declared capacity, or leave the capacity unrecorded.");
    }
    if (error instanceof Error && error.message === "CAPACITY_REQUIRED") {
      throw new ApiError(400, "A capacity unit without a declared capacity is not a measurement.");
    }
    throw error;
  }
}

export async function createFacility(actor: Actor, divisionId: string, input: unknown) {
  const data = facilityInput.parse(input);
  await requireWriteAccess(actor, divisionId);
  const division = requireFound(await prisma.division.findUnique({ where: { id: divisionId } }), "Division not found.");
  assertCapacityPair(data.nominalCapacity, data.capacityUnit);
  if (data.parentId) await resolveParent(division.id, null, data.parentId);

  return withAudit(
    (tx) =>
      tx.location.create({
        data: {
          divisionId: division.id,
          name: data.name,
          kind: data.kind ?? data.facilityType ?? "FARM",
          facilityType: data.facilityType,
          status: data.status ?? "OPERATIONAL",
          parentId: data.parentId,
          areaHectares: data.areaHectares,
          nominalCapacity: data.nominalCapacity,
          capacityUnit: data.capacityUnit,
          notes: data.notes
        }
      }),
    (facility) => ({
      actorId: actor.id,
      action: "facility.create",
      entityType: "Location",
      entityId: facility.id,
      divisionId: division.id,
      context: {
        name: facility.name,
        facilityType: facility.facilityType,
        parentId: facility.parentId,
        areaHectares: data.areaHectares ?? null,
        nominalCapacity: data.nominalCapacity ?? null,
        capacityUnit: data.capacityUnit ?? null
      }
    })
  );
}

/**
 * Refuses to retire a facility that is still in use. Decommissioning is a
 * statement about the site, so the site must first be empty of live occupancy.
 */
async function assertCanDecommission(facilityId: string): Promise<void> {
  const [units, animals, children] = await Promise.all([
    prisma.aquacultureUnit.count({ where: { locationId: facilityId, isActive: true } }),
    prisma.animal.count({ where: { locationId: facilityId, status: { in: [...OCCUPYING_ANIMAL_STATUSES] } } }),
    prisma.location.count({ where: { parentId: facilityId, status: { not: "DECOMMISSIONED" } } })
  ]);
  const occupied: string[] = [];
  if (units > 0) occupied.push(`${units} active aquaculture unit(s)`);
  if (animals > 0) occupied.push(`${animals} animal record(s) still on site`);
  if (children > 0) occupied.push(`${children} facility child record(s) still in service`);
  if (occupied.length > 0) {
    throw new ApiError(409, `This facility is still in use: ${occupied.join(", ")}. Move or retire them first.`);
  }
}

export async function updateFacility(actor: Actor, facilityId: string, input: unknown) {
  const data = facilityUpdateInput.parse(input);
  const facility = await resolveFacility(actor, facilityId, "WRITE");

  const nextCapacity = data.nominalCapacity === undefined ? facility.nominalCapacity : data.nominalCapacity;
  const nextUnit = data.capacityUnit === undefined ? facility.capacityUnit : data.capacityUnit;
  assertCapacityPair(nextCapacity, nextUnit);

  if (data.parentId !== undefined && data.parentId !== null) {
    await resolveParent(facility.divisionId, facility.id, data.parentId);
  }
  if (data.status === "DECOMMISSIONED" && facility.status !== "DECOMMISSIONED") {
    await assertCanDecommission(facility.id);
  }

  return withAudit(
    (tx) =>
      tx.location.update({
        where: { id: facility.id },
        data: {
          name: data.name,
          kind: data.kind,
          facilityType: data.facilityType,
          status: data.status,
          parentId: data.parentId,
          areaHectares: data.areaHectares,
          nominalCapacity: data.nominalCapacity,
          capacityUnit: data.capacityUnit,
          notes: data.notes
        }
      }),
    (updated) => ({
      actorId: actor.id,
      action: "facility.update",
      entityType: "Location",
      entityId: updated.id,
      divisionId: updated.divisionId,
      context: {
        statusBefore: facility.status,
        statusAfter: updated.status,
        facilityType: updated.facilityType,
        parentId: updated.parentId
      }
    })
  );
}

export async function recordFacilityMaintenance(actor: Actor, facilityId: string, input: unknown) {
  const data = maintenanceInput.parse(input);
  const facility = await resolveFacility(actor, facilityId, "WRITE");
  const performedAt = parseDate(data.performedAt, "performedAt");
  if (performedAt.getTime() > Date.now() + 60_000) {
    throw new ApiError(400, "Maintenance cannot be recorded as performed in the future.");
  }

  return withAudit(
    (tx) =>
      tx.facilityMaintenance.create({
        data: {
          locationId: facility.id,
          kind: data.kind,
          performedAt,
          summary: data.summary,
          sourceRef: data.sourceRef,
          recordedById: actor.id
        }
      }),
    (record) => ({
      actorId: actor.id,
      action: "facility.maintenance.record",
      entityType: "FacilityMaintenance",
      entityId: record.id,
      divisionId: facility.divisionId,
      context: { facilityId: facility.id, kind: record.kind, verification: record.verification }
    })
  );
}

/**
 * Confirming a maintenance record is a management act and needs the evidence
 * reference that supports it. A record can be decided once: the decision is a
 * historical fact, not a mutable field.
 */
export async function decideFacilityMaintenance(
  actor: Actor,
  facilityId: string,
  maintenanceId: string,
  input: unknown
) {
  if (!hasCapability(actor, "asset:verify")) {
    throw new ApiError(403, "Only management can confirm or dispute a maintenance record.");
  }
  const data = maintenanceDecisionInput.parse(input);
  const facility = await resolveFacility(actor, facilityId, "READ");
  const record = requireFound(
    await prisma.facilityMaintenance.findUnique({ where: { id: maintenanceId } }),
    "Maintenance record not found."
  );
  if (record.locationId !== facility.id) {
    throw new ApiError(404, "Maintenance record not found.");
  }
  if (record.verification !== "PENDING") {
    throw new ApiError(409, "This maintenance record has already been decided.");
  }

  return withAudit(
    (tx) =>
      tx.facilityMaintenance.update({
        where: { id: record.id },
        data: {
          verification: data.verification,
          decidedById: actor.id,
          decidedAt: new Date(),
          sourceRef: record.sourceRef ?? data.evidenceRef
        }
      }),
    (updated) => ({
      actorId: actor.id,
      action: "facility.maintenance.decide",
      entityType: "FacilityMaintenance",
      entityId: updated.id,
      divisionId: facility.divisionId,
      context: {
        facilityId: facility.id,
        verification: updated.verification,
        evidenceRef: data.evidenceRef
      }
    })
  );
}

const decimalToNumber = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  return typeof value === "number" ? value : Number(value);
};

export async function listFacilityRegister(actor: Actor, divisionId?: string) {
  if (divisionId) await assertDivisionAccess(actor, divisionId, "READ");
  const ids = divisionId ? [divisionId] : await visibleDivisionIds(actor);
  const where = ids === null ? {} : { divisionId: { in: ids } };

  const rows = await prisma.location.findMany({
    where,
    orderBy: [{ divisionId: "asc" }, { name: "asc" }],
    include: {
      division: { select: { id: true, name: true } },
      parent: { select: { id: true, name: true } },
      _count: { select: { children: true, units: true, animals: true, assets: true, maintenance: true } },
      maintenance: {
        orderBy: { performedAt: "desc" },
        take: 1,
        select: { performedAt: true, kind: true, verification: true, summary: true }
      }
    }
  });

  const facilities = rows.map((row) => ({
    id: row.id,
    divisionId: row.divisionId,
    divisionName: row.division.name,
    name: row.name,
    kind: row.kind,
    facilityType: row.facilityType,
    status: row.status,
    parentId: row.parentId,
    parentName: row.parent?.name ?? null,
    areaHectares: decimalToNumber(row.areaHectares),
    nominalCapacity: row.nominalCapacity,
    capacityUnit: row.capacityUnit,
    notes: row.notes,
    childCount: row._count.children,
    unitCount: row._count.units,
    animalCount: row._count.animals,
    assetCount: row._count.assets,
    maintenanceCount: row._count.maintenance,
    lastMaintenance: row.maintenance[0]
      ? {
          performedAt: row.maintenance[0].performedAt,
          kind: row.maintenance[0].kind,
          verification: row.maintenance[0].verification,
          summary: row.maintenance[0].summary
        }
      : null
  }));

  const pending = await prisma.facilityMaintenance.groupBy({
    by: ["locationId"],
    where: { locationId: { in: facilities.map((facility) => facility.id) }, verification: "PENDING" },
    _count: { _all: true }
  });
  const pendingByFacility = new Map(pending.map((row) => [row.locationId, row._count._all]));

  const extentRows: FacilityExtentRow[] = facilities.map((facility) => ({
    facilityType: facility.facilityType,
    status: facility.status,
    areaHectares: facility.areaHectares,
    nominalCapacity: facility.nominalCapacity,
    capacityUnit: facility.capacityUnit
  }));

  return {
    facilities: facilities.map((facility) => ({
      ...facility,
      pendingMaintenance: pendingByFacility.get(facility.id) ?? 0
    })),
    summary: summariseFacilityExtent(extentRows)
  };
}

/**
 * Maintenance records awaiting a management decision, across the divisions the
 * actor can see. Pending first: an undecided record is the open work.
 */
export async function listMaintenanceQueue(actor: Actor, options: { limit?: number } = {}) {
  const ids = await visibleDivisionIds(actor);
  const rows = await prisma.facilityMaintenance.findMany({
    where: {
      location: ids === null ? {} : { divisionId: { in: ids } }
    },
    orderBy: [{ verification: "asc" }, { performedAt: "desc" }],
    take: Math.min(Math.max(options.limit ?? 40, 1), 200),
    include: {
      location: { select: { id: true, name: true, divisionId: true, division: { select: { name: true } } } }
    }
  });
  return rows.map((record) => ({
    id: record.id,
    facilityId: record.locationId,
    facilityName: record.location.name,
    divisionName: record.location.division.name,
    kind: record.kind,
    performedAt: record.performedAt,
    summary: record.summary,
    verification: record.verification,
    sourceRef: record.sourceRef,
    decidedAt: record.decidedAt
  }));
}

export async function facilityDetail(actor: Actor, facilityId: string) {
  const facility = await resolveFacility(actor, facilityId, "READ");
  const [children, maintenance] = await Promise.all([
    prisma.location.findMany({
      where: { parentId: facility.id },
      orderBy: { name: "asc" },
      select: { id: true, name: true, facilityType: true, status: true }
    }),
    prisma.facilityMaintenance.findMany({
      where: { locationId: facility.id },
      orderBy: { performedAt: "desc" },
      take: 50
    })
  ]);
  return {
    facility: {
      ...facility,
      areaHectares: decimalToNumber(facility.areaHectares)
    },
    children,
    maintenance: maintenance.map((record) => ({
      id: record.id,
      kind: record.kind,
      performedAt: record.performedAt,
      summary: record.summary,
      verification: record.verification,
      sourceRef: record.sourceRef,
      decidedAt: record.decidedAt
    }))
  };
}
