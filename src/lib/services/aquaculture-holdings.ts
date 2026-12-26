import { Prisma, AquacultureHoldingState, AquacultureQuantityStatus, AquacultureSnapshotVerification } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { withAudit } from "../audit";
import { assertDivisionAccess, visibleDivisionIds } from "../access";
import { hasCapability, type Actor } from "../permissions";

const holdingInput = z.object({
  unitId: z.string().min(1),
  state: z.nativeEnum(AquacultureHoldingState),
  cohortLabel: z.string().trim().min(1).max(120).optional(),
  species: z.string().trim().min(1).max(60).default("Catfish"),
  cohortStage: z.string().trim().min(1).max(60).optional(),
  stage: z.string().trim().max(60).optional(),
  quantity: z.coerce.number().positive().max(999999999).optional(),
  quantityStatus: z.nativeEnum(AquacultureQuantityStatus).default("UNKNOWN"),
  sexComposition: z.object({ females: z.number().int().nonnegative().optional(), males: z.number().int().nonnegative().optional() }).optional(),
  notes: z.string().trim().max(1000).optional()
}).superRefine((value, ctx) => {
  if (value.state === "PRESENT" && (!value.cohortLabel || value.quantity === undefined || value.quantityStatus === "UNKNOWN")) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Present holdings require a cohort, quantity and ESTIMATED or CONFIRMED status." });
  }
  if (value.state === "EMPTY" && (value.cohortLabel || (value.quantity !== undefined && value.quantity !== 0))) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Empty holdings cannot include a cohort or non-zero quantity." });
  }
  if (value.state === "UNKNOWN" && value.quantity !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Unknown holdings must not include a quantity." });
  }
});

export const holdingsSnapshotInput = z.object({
  divisionId: z.string().min(1),
  asOf: z.coerce.date(),
  source: z.object({
    description: z.string().trim().min(1).max(500),
    reportedBy: z.string().trim().max(120).optional(),
    reference: z.string().trim().max(240).optional()
  }),
  holdings: z.array(holdingInput).min(1).max(200)
});

export async function listHoldingsSnapshots(actor: Actor, divisionId?: string) {
  if (divisionId) await assertDivisionAccess(actor, divisionId, "READ");
  const ids = await visibleDivisionIds(actor);
  return prisma.aquacultureHoldingsSnapshot.findMany({
    where: divisionId ? { divisionId } : ids === null ? {} : { divisionId: { in: ids } },
    orderBy: { asOf: "desc" },
    include: {
      division: { select: { id: true, name: true } },
      verifiedBy: { select: { id: true, name: true } },
      holdings: {
        orderBy: { unit: { name: "asc" } },
        include: {
          unit: { select: { id: true, name: true, type: true } },
          cohort: { select: { id: true, label: true, species: true, stage: true } }
        }
      }
    }
  });
}

export async function createHoldingsSnapshot(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record aquaculture holdings.");
  const data = holdingsSnapshotInput.parse(input);
  await assertDivisionAccess(actor, data.divisionId, "WRITE");
  const unitIds = [...new Set(data.holdings.map((item) => item.unitId))];
  const units = await prisma.aquacultureUnit.findMany({ where: { id: { in: unitIds } }, select: { id: true, divisionId: true } });
  if (units.length !== unitIds.length || units.some((unit) => unit.divisionId !== data.divisionId)) {
    throw new ApiError(400, "Every pond or tank must exist in the selected division.");
  }
  const uniquePlacementKeys = new Set<string>();
  for (const holding of data.holdings) {
    const key = `${holding.unitId}::${holding.cohortLabel ?? holding.state}`;
    if (uniquePlacementKeys.has(key)) throw new ApiError(400, "Duplicate cohort placement for a unit.");
    uniquePlacementKeys.add(key);
  }
  return withAudit(async (tx) => {
    const snapshot = await tx.aquacultureHoldingsSnapshot.create({
      data: {
        id: `aqua-snapshot-${crypto.randomUUID()}`,
        divisionId: data.divisionId,
        asOf: data.asOf,
        verification: AquacultureSnapshotVerification.UNVERIFIED,
        source: data.source as Prisma.InputJsonValue
      }
    });
    for (const item of data.holdings) {
      let cohortId: string | null = null;
      if (item.state === "PRESENT" && item.cohortLabel) {
        const cohort = await tx.aquacultureStockCohort.upsert({
          where: { divisionId_label: { divisionId: data.divisionId, label: item.cohortLabel } },
          create: {
            id: `aqua-cohort-${crypto.randomUUID()}`,
            divisionId: data.divisionId,
            label: item.cohortLabel,
            species: item.species,
            stage: item.cohortStage ?? item.stage ?? "UNKNOWN",
            provenance: { source: data.source } as Prisma.InputJsonValue
          },
          update: {}
        });
        cohortId = cohort.id;
      }
      await tx.aquacultureHolding.create({
        data: {
          id: `aqua-holding-${crypto.randomUUID()}`,
          snapshotId: snapshot.id,
          unitId: item.unitId,
          cohortId,
          state: item.state,
          quantity: item.state === "EMPTY" ? new Prisma.Decimal(0) : item.quantity === undefined ? null : new Prisma.Decimal(item.quantity),
          quantityStatus: item.state === "EMPTY" ? AquacultureQuantityStatus.CONFIRMED : item.state === "UNKNOWN" ? AquacultureQuantityStatus.UNKNOWN : item.quantityStatus,
          stage: item.stage,
          sexComposition: item.sexComposition as Prisma.InputJsonValue | undefined,
          notes: item.notes
        }
      });
    }
    return snapshot;
  }, (snapshot) => ({
    actorId: actor.id,
    action: "aqua.holdings.snapshot.create",
    entityType: "AquacultureHoldingsSnapshot",
    entityId: snapshot.id,
    divisionId: snapshot.divisionId,
    context: { asOf: snapshot.asOf.toISOString(), holdingCount: data.holdings.length, verification: "UNVERIFIED", source: JSON.parse(JSON.stringify(data.source)) } as Prisma.InputJsonValue
  }));
}

export async function getLatestHoldingsSnapshot(actor: Actor, divisionId: string) {
  await assertDivisionAccess(actor, divisionId, "READ");
  const rows = await listHoldingsSnapshots(actor, divisionId);
  return rows[0] ?? null;
}

export async function verifyHoldingsSnapshot(actor: Actor, snapshotId: string) {
  if (!hasCapability(actor, "asset:verify")) throw new ApiError(403, "You are not allowed to verify holdings snapshots.");
  const snapshot = await prisma.aquacultureHoldingsSnapshot.findUnique({ where: { id: snapshotId } });
  if (!snapshot) throw new ApiError(404, "Holdings snapshot not found.");
  await assertDivisionAccess(actor, snapshot.divisionId, "READ");
  if (snapshot.verification !== AquacultureSnapshotVerification.UNVERIFIED) {
    throw new ApiError(409, "Only unverified snapshots can be verified.");
  }
  return withAudit(async (tx) => tx.aquacultureHoldingsSnapshot.update({
    where: { id: snapshotId },
    data: {
      verification: AquacultureSnapshotVerification.USER_CONFIRMED,
      verifiedById: actor.id,
      verifiedAt: new Date()
    }
  }), (updated) => ({
    actorId: actor.id,
    action: "aqua.holdings.snapshot.verify",
    entityType: "AquacultureHoldingsSnapshot",
    entityId: updated.id,
    divisionId: updated.divisionId,
    context: { verification: "USER_CONFIRMED", verifiedAt: updated.verifiedAt?.toISOString() }
  }));
}
