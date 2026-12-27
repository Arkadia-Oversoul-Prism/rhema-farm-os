/**
 * Prisma implementation of the read-only port.
 *
 * Every query is a `findMany`/`findFirst`/`findUnique`. There is no create,
 * update, upsert or delete in this file, and the integration surface exposes no
 * writer. That is the read-only guarantee the directive asks this stage to prove.
 */
import { prisma } from "../../db";
import type {
  FarmActorRecord,
  FarmApprovalRecord,
  FarmAssetRecord,
  FarmDeliverableRecord,
  FarmDivision,
  FarmEventRecord,
  FarmOrganisation,
  FarmProductionRecord,
  FarmReadPort,
  FarmScope,
  FarmTaskRecord
} from "./port";

const ACTOR_SELECT = {
  id: true,
  orgId: true,
  name: true,
  email: true,
  role: true,
  isActive: true,
  canAccessRecipes: true,
  canAccessFinance: true,
  divisionAccess: { select: { divisionId: true, level: true } }
} as const;

/** `null` scope means every division; `[]` means none and is never widened. */
function divisionFilter(scope: FarmScope): Record<string, unknown> {
  if (scope.divisionIds === null) return {};
  return { divisionId: { in: scope.divisionIds } };
}

function iso(value: Date | null | undefined): string | null {
  return value ? value.toISOString() : null;
}

function quantity(value: { toNumber(): number } | null): number | null {
  return value === null ? null : value.toNumber();
}

/** Reads a declared provenance class out of a JSON provenance bag, if one is there. */
function declaredSourceClass(provenance: unknown): string | null {
  if (!provenance || typeof provenance !== "object") return null;
  const bag = provenance as Record<string, unknown>;
  for (const key of ["source_class", "sourceClass"]) {
    const value = bag[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return null;
}

export const prismaFarmReadPort: FarmReadPort = {
  async findActorByVerifiedEmail(email: string): Promise<FarmActorRecord | null> {
    const record = await prisma.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: ACTOR_SELECT
    });
    return record as FarmActorRecord | null;
  },

  async findActorById(id: string): Promise<FarmActorRecord | null> {
    const record = await prisma.user.findUnique({ where: { id }, select: ACTOR_SELECT });
    return record as FarmActorRecord | null;
  },

  async readOrganisation(orgId: string): Promise<FarmOrganisation | null> {
    return prisma.organisation.findUnique({ where: { id: orgId }, select: { id: true, name: true } });
  },

  async readDivisions(scope: FarmScope): Promise<FarmDivision[]> {
    const scopeFilter =
      scope.divisionIds === null ? {} : { id: { in: scope.divisionIds } };
    return prisma.division.findMany({
      where: { orgId: scope.orgId, isActive: true, ...scopeFilter },
      select: { id: true, code: true, name: true, isActive: true },
      orderBy: { code: "asc" },
      take: scope.limit
    });
  },

  async readProductions(scope: FarmScope): Promise<FarmProductionRecord[]> {
    const [batches, holdings, litters] = await Promise.all([
      prisma.productionBatch.findMany({
        where: { ...divisionFilter(scope), division: { orgId: scope.orgId } },
        select: {
          id: true,
          divisionId: true,
          batchCode: true,
          status: true,
          plannedAt: true,
          producedAt: true,
          outputKg: true
        },
        orderBy: { plannedAt: "desc" },
        take: scope.limit
      }),
      prisma.aquacultureHolding.findMany({
        // The scope filter is applied to the snapshot, which carries its own
        // divisionId, so a holding cannot be read outside its division.
        where: { snapshot: { division: { orgId: scope.orgId }, ...divisionFilter(scope) } },
        select: {
          id: true,
          state: true,
          quantity: true,
          quantityStatus: true,
          createdAt: true,
          cohort: { select: { label: true, provenance: true } },
          unit: { select: { name: true } },
          // A holding carries no division of its own; the snapshot it belongs to
          // does, and that is the division the caller is authorized against.
          snapshot: { select: { asOf: true, verification: true, divisionId: true } }
        },
        orderBy: { snapshot: { asOf: "desc" } },
        take: scope.limit
      }),
      prisma.litter.findMany({
        where: { ...divisionFilter(scope), division: { orgId: scope.orgId } },
        select: { id: true, divisionId: true, bornAt: true, totalBorn: true, bornAlive: true },
        orderBy: { bornAt: "desc" },
        take: scope.limit
      })
    ]);

    const projected: FarmProductionRecord[] = [
      ...batches.map((batch) => ({
        kind: "FEED_BATCH" as const,
        id: batch.id,
        label: batch.batchCode,
        divisionId: batch.divisionId,
        status: batch.status,
        recordedAt: batch.plannedAt.toISOString(),
        startedAt: iso(batch.producedAt),
        quantity: quantity(batch.outputKg),
        quantityUnit: "kg",
        // A batch that has not been produced has no output quantity. Reporting 0
        // would assert a measurement nobody took.
        quantityStatus: batch.outputKg === null ? ("UNKNOWN" as const) : ("CONFIRMED" as const),
        verification: null,
        sourceClass: null,
        reconstructed: false,
        hasPhotographicEvidence: false
      })),
      ...holdings.map((holding) => ({
        kind: "AQUACULTURE_HOLDING" as const,
        id: holding.id,
        label: `${holding.unit.name}${holding.cohort ? ` / ${holding.cohort.label}` : ""}`,
        divisionId: holding.snapshot.divisionId,
        status: holding.state,
        recordedAt: holding.snapshot.asOf.toISOString(),
        startedAt: iso(holding.createdAt),
        quantity: quantity(holding.quantity),
        quantityUnit: "fish",
        quantityStatus: holding.quantityStatus,
        verification: holding.snapshot.verification,
        sourceClass: declaredSourceClass(holding.cohort?.provenance),
        reconstructed: false,
        hasPhotographicEvidence: false
      })),
      ...litters.map((litter) => ({
        kind: "LITTER" as const,
        id: litter.id,
        label: `litter ${litter.bornAt.toISOString().slice(0, 10)}`,
        divisionId: litter.divisionId,
        status: "BORN",
        recordedAt: litter.bornAt.toISOString(),
        startedAt: litter.bornAt.toISOString(),
        quantity: litter.bornAlive,
        quantityUnit: "animals",
        quantityStatus: "CONFIRMED" as const,
        verification: null,
        sourceClass: null,
        reconstructed: false,
        hasPhotographicEvidence: false
      }))
    ];

    return projected
      .sort((left, right) => right.recordedAt.localeCompare(left.recordedAt))
      .slice(0, scope.limit);
  },

  async readTasks(scope: FarmScope): Promise<FarmTaskRecord[]> {
    const rows = await prisma.task.findMany({
      where: { ...divisionFilter(scope), division: { orgId: scope.orgId } },
      select: {
        id: true,
        divisionId: true,
        title: true,
        status: true,
        assignedToId: true,
        dueAt: true,
        createdAt: true
      },
      orderBy: { createdAt: "desc" },
      take: scope.limit
    });
    return rows.map((row) => ({
      id: row.id,
      divisionId: row.divisionId,
      title: row.title,
      status: row.status,
      assignedToId: row.assignedToId,
      dueAt: iso(row.dueAt),
      createdAt: row.createdAt.toISOString()
    }));
  },

  async readAssets(scope: FarmScope): Promise<FarmAssetRecord[]> {
    const rows = await prisma.asset.findMany({
      where: {
        ...divisionFilter(scope),
        OR: [{ divisionId: { not: null } }, { divisionId: null }]
      },
      select: {
        id: true,
        name: true,
        category: true,
        divisionId: true,
        ownerType: true,
        verificationStatus: true,
        identifier: true,
        createdAt: true
      },
      orderBy: { createdAt: "desc" },
      take: scope.limit
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      category: row.category,
      divisionId: row.divisionId,
      ownerType: row.ownerType,
      verificationStatus: row.verificationStatus,
      identifier: row.identifier,
      createdAt: row.createdAt.toISOString()
    }));
  },

  async readEvents(scope: FarmScope): Promise<FarmEventRecord[]> {
    const rows = await prisma.auditEvent.findMany({
      where: divisionFilter(scope),
      select: {
        id: true,
        action: true,
        entityType: true,
        entityId: true,
        divisionId: true,
        createdAt: true
      },
      orderBy: { createdAt: "desc" },
      take: scope.limit
    });
    return rows.map((row) => ({
      id: row.id,
      action: row.action,
      entityType: row.entityType,
      entityId: row.entityId,
      divisionId: row.divisionId,
      createdAt: row.createdAt.toISOString()
    }));
  },

  async readDeliverables(scope: FarmScope): Promise<FarmDeliverableRecord[]> {
    const rows = await prisma.dailyReport.findMany({
      where: { ...divisionFilter(scope), division: { orgId: scope.orgId } },
      select: { id: true, divisionId: true, reportDate: true, status: true, authorId: true },
      orderBy: { reportDate: "desc" },
      take: scope.limit
    });
    return rows.map((row) => ({
      id: row.id,
      divisionId: row.divisionId,
      reportDate: row.reportDate.toISOString(),
      status: row.status,
      authorId: row.authorId
    }));
  },

  async readApprovals(scope: FarmScope): Promise<FarmApprovalRecord[]> {
    const [assets, snapshots, reconstructions] = await Promise.all([
      prisma.asset.findMany({
        where: { ...divisionFilter(scope), verificationStatus: "PENDING" },
        select: { id: true, divisionId: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: scope.limit
      }),
      prisma.aquacultureHoldingsSnapshot.findMany({
        where: { ...divisionFilter(scope), verification: "UNVERIFIED" },
        select: { id: true, divisionId: true, createdAt: true },
        orderBy: { createdAt: "desc" },
        take: scope.limit
      }),
      // A reconstruction has no division of its own, so it is only reported to a
      // caller whose scope is the whole organisation. Reporting it to a
      // division-scoped caller would leak a record outside their boundary.
      scope.divisionIds === null
        ? prisma.historicalReconstructionRecord.findMany({
            where: { humanConfirmationRequired: true },
            select: { id: true, importedAt: true },
            orderBy: { importedAt: "desc" },
            take: scope.limit
          })
        : Promise.resolve([] as { id: string; importedAt: Date }[])
    ]);

    const approvals: FarmApprovalRecord[] = [
      ...assets.map((row) => ({
        id: row.id,
        kind: "ASSET_VERIFICATION" as const,
        subjectId: row.id,
        divisionId: row.divisionId,
        recordedAt: row.createdAt.toISOString()
      })),
      ...snapshots.map((row) => ({
        id: row.id,
        kind: "SNAPSHOT_VERIFICATION" as const,
        subjectId: row.id,
        divisionId: row.divisionId,
        recordedAt: row.createdAt.toISOString()
      })),
      ...reconstructions.map((row) => ({
        id: row.id,
        kind: "RECONSTRUCTION_CONFIRMATION" as const,
        subjectId: row.id,
        divisionId: null,
        recordedAt: row.importedAt.toISOString()
      }))
    ];
    return approvals
      .sort((left, right) => right.recordedAt.localeCompare(left.recordedAt))
      .slice(0, scope.limit);
  }
};
