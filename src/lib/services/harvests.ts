import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { ApiError, NotFoundError } from "../errors";
import { withAudit } from "../audit";
import { assertDivisionAccess, divisionScope, visibleDivisionIds } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { parseDate } from "../http";
import { requireFound, toNumber } from "./common";
import {
  HarvestRuleError,
  assertProvenanceIsTraceable,
  harvestDecisionInput,
  harvestInput,
  resolveQuantity,
  type HarvestProvenance
} from "../harvest-validation";
import { summariseHarvests, type HarvestRow, type HarvestVerification } from "../harvest-metrics";

const HARVEST_INCLUDE = {
  division: { select: { id: true, name: true, code: true } },
  location: { select: { id: true, name: true } },
  cycle: { select: { id: true, name: true } }
} satisfies Prisma.HarvestRecordInclude;

type HarvestRecordWithRefs = Prisma.HarvestRecordGetPayload<{ include: typeof HARVEST_INCLUDE }>;

export type HarvestView = {
  id: string;
  divisionId: string;
  division: { id: string; name: string; code: string };
  location: { id: string; name: string } | null;
  cycle: { id: string; name: string } | null;
  product: string;
  harvestedAt: string;
  quantity: number | null;
  quantityUnit: string | null;
  quantityStatus: string;
  provenance: HarvestProvenance;
  verification: HarvestVerification;
  sourceRef: string | null;
  notes: string | null;
  decidedAt: string | null;
  createdAt: string;
};

function view(row: HarvestRecordWithRefs): HarvestView {
  return {
    id: row.id,
    divisionId: row.divisionId,
    division: row.division,
    location: row.location,
    cycle: row.cycle,
    product: row.product,
    harvestedAt: row.harvestedAt.toISOString(),
    quantity: row.quantity === null ? null : toNumber(row.quantity),
    quantityUnit: row.quantityUnit,
    quantityStatus: row.quantityStatus,
    provenance: row.provenance,
    verification: row.verification,
    sourceRef: row.sourceRef,
    notes: row.notes,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString()
  };
}

/** A domain rule is a rejected request, not a server fault. */
function rule<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof HarvestRuleError) throw new ApiError(400, error.message);
    throw error;
  }
}

async function actorOrgId(actor: Actor): Promise<string> {
  const user = requireFound(
    await prisma.user.findUnique({ where: { id: actor.id }, select: { orgId: true } }),
    "Your account is no longer active."
  );
  return user.orgId;
}

/**
 * Division access alone is not tenancy. `assertDivisionAccess` short-circuits for
 * an administrator, so an administrator of a *different* organisation would pass
 * it. Every harvest read is therefore also scoped to the actor's own
 * organisation, and a row outside it is concealed rather than refused: the
 * caller must not learn that the record exists.
 */
async function assertOwnOrganisation(actor: Actor, divisionId: string): Promise<void> {
  const division = await prisma.division.findUnique({ where: { id: divisionId }, select: { orgId: true } });
  if (!division || division.orgId !== (await actorOrgId(actor))) {
    throw new NotFoundError("Harvest not found.");
  }
}

async function requireWriteAccess(actor: Actor, divisionId: string): Promise<void> {
  if (!hasCapability(actor, "ops:write")) {
    throw new ApiError(403, "Only operations roles can record or decide a harvest.");
  }
  await assertDivisionAccess(actor, divisionId, "WRITE");
}

/**
 * A cycle is only referenceable from the division that owns its unit. Accepting a
 * cycle from another division would attach a harvest to a production run the
 * caller cannot see.
 */
async function resolveCycleDivision(cycleId: string): Promise<string> {
  const cycle = requireFound(
    await prisma.aquacultureCycle.findUnique({
      where: { id: cycleId },
      select: { id: true, unit: { select: { divisionId: true } } }
    }),
    "Aquaculture cycle not found."
  );
  return cycle.unit.divisionId;
}

export async function createHarvest(actor: Actor, input: unknown) {
  const data = harvestInput.parse(input);
  await requireWriteAccess(actor, data.divisionId);

  const division = requireFound(
    await prisma.division.findFirst({ where: { id: data.divisionId, orgId: await actorOrgId(actor) } }),
    "Division not found."
  );

  if (data.locationId) {
    const location = requireFound(
      await prisma.location.findUnique({ where: { id: data.locationId }, select: { divisionId: true } }),
      "Location not found."
    );
    if (location.divisionId !== division.id) {
      throw new ApiError(400, "A harvest location must belong to the harvest's own division.");
    }
  }

  if (data.cycleId) {
    const cycleDivisionId = await resolveCycleDivision(data.cycleId);
    if (cycleDivisionId !== division.id) {
      throw new ApiError(400, "A harvest cycle must belong to the harvest's own division.");
    }
  }

  const harvestedAt = parseDate(data.harvestedAt, "harvestedAt");
  if (harvestedAt.getTime() > Date.now()) {
    throw new ApiError(400, "A harvest cannot be recorded in the future.");
  }

  const quantity = rule(() => {
    const resolved = resolveQuantity(data);
    assertProvenanceIsTraceable(data.provenance, data.sourceRef ?? null);
    return resolved;
  });

  const created = await withAudit(
    (tx) =>
      tx.harvestRecord.create({
        data: {
          divisionId: division.id,
          locationId: data.locationId ?? null,
          cycleId: data.cycleId ?? null,
          product: data.product,
          harvestedAt,
          quantity: quantity.quantity,
          quantityUnit: quantity.quantityUnit,
          quantityStatus: quantity.quantityStatus,
          provenance: data.provenance,
          sourceRef: data.sourceRef ?? null,
          notes: data.notes ?? null,
          recordedById: actor.id
        },
        include: HARVEST_INCLUDE
      }),
    (harvest) => ({
      actorId: actor.id,
      action: "harvest.create",
      entityType: "HarvestRecord",
      entityId: harvest.id,
      divisionId: division.id,
      context: {
        product: harvest.product,
        provenance: harvest.provenance,
        quantityStatus: harvest.quantityStatus,
        quantity: quantity.quantity,
        quantityUnit: quantity.quantityUnit,
        sourceRef: harvest.sourceRef
      }
    })
  );

  return view(created);
}

export type HarvestFilters = {
  divisionId?: string;
  cycleId?: string;
  provenance?: HarvestProvenance;
  verification?: HarvestVerification;
  from?: string;
  to?: string;
};

async function buildWhere(actor: Actor, filters: HarvestFilters): Promise<Prisma.HarvestRecordWhereInput> {
  if (filters.divisionId) await assertDivisionAccess(actor, filters.divisionId, "READ");
  const scope = divisionScope(await visibleDivisionIds(actor));

  const where: Prisma.HarvestRecordWhereInput = {
    ...scope,
    division: { orgId: await actorOrgId(actor) }
  };
  if (filters.divisionId) where.divisionId = filters.divisionId;
  if (filters.cycleId) where.cycleId = filters.cycleId;
  if (filters.provenance) where.provenance = filters.provenance;
  if (filters.verification) where.verification = filters.verification;
  if (filters.from || filters.to) {
    const range: Prisma.DateTimeFilter = {};
    if (filters.from) range.gte = parseDate(filters.from, "from");
    if (filters.to) range.lte = parseDate(filters.to, "to");
    where.harvestedAt = range;
  }
  return where;
}

function toRow(row: HarvestRecordWithRefs): HarvestRow {
  return {
    provenance: row.provenance,
    verification: row.verification,
    quantity: row.quantity === null ? null : toNumber(row.quantity),
    quantityUnit: row.quantityUnit
  };
}

export async function listHarvests(actor: Actor, filters: HarvestFilters) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to read harvests.");
  const where = await buildWhere(actor, filters);
  const rows = await prisma.harvestRecord.findMany({
    where,
    include: HARVEST_INCLUDE,
    orderBy: [{ harvestedAt: "desc" }, { createdAt: "desc" }]
  });
  return { harvests: rows.map(view), summary: summariseHarvests(rows.map(toRow)) };
}

export async function harvestDetail(actor: Actor, harvestId: string) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to read harvests.");
  const harvest = requireFound(
    await prisma.harvestRecord.findUnique({ where: { id: harvestId }, include: HARVEST_INCLUDE }),
    "Harvest not found."
  );
  await assertOwnOrganisation(actor, harvest.divisionId);
  await assertDivisionAccess(actor, harvest.divisionId, "READ");
  return view(harvest);
}

/**
 * A human decision is what turns a record into confirmed operational data. It is
 * never applied at creation: a reconstructed harvest that arrived as confirmed
 * would be indistinguishable from an observation nobody made.
 */
export async function decideHarvest(actor: Actor, harvestId: string, input: unknown) {
  const data = harvestDecisionInput.parse(input);
  const harvest = requireFound(
    await prisma.harvestRecord.findUnique({
      where: { id: harvestId },
      select: { id: true, divisionId: true, verification: true, provenance: true }
    }),
    "Harvest not found."
  );
  await assertOwnOrganisation(actor, harvest.divisionId);
  await requireWriteAccess(actor, harvest.divisionId);

  if (harvest.verification === "VERIFIED" && data.decision === "VERIFIED") {
    throw new ApiError(409, "This harvest is already confirmed.");
  }

  const updated = await withAudit(
    (tx) =>
      tx.harvestRecord.update({
        where: { id: harvest.id },
        data: { verification: data.decision, decidedById: actor.id, decidedAt: new Date() },
        include: HARVEST_INCLUDE
      }),
    (row) => {
      const context = {
        provenance: row.provenance,
        evidenceRef: data.evidenceRef,
        previousVerification: harvest.verification
      };
      // Both actions are written as literals so the audit inventory can see them; a
      // computed action would leave the decision outside the inventory that exists to
      // catch an unaudited mutation.
      return data.decision === "VERIFIED"
        ? { actorId: actor.id, action: "harvest.verify", entityType: "HarvestRecord", entityId: row.id, divisionId: row.divisionId, context }
        : { actorId: actor.id, action: "harvest.dispute", entityType: "HarvestRecord", entityId: row.id, divisionId: row.divisionId, context };
    }
  );

  return view(updated);
}
