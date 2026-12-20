import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { withAudit } from "../audit";
import { actorOrgId, assertDivisionAccess, hasOrgWideAccess, visibleDivisionIds } from "../access";
import { hasCapability, isReadOnly, type Actor } from "../permissions";
import { requireFound } from "./common";
import { parseDate } from "../http";

const ownerTypeEnum = z.enum(["COMPANY", "INDIVIDUAL", "FAMILY", "CHURCH", "SHARED", "RENTAL", "UNKNOWN"]);

export const assetInput = z.object({
  divisionId: z.string().optional(),
  locationId: z.string().optional(),
  name: z.string().trim().min(1).max(120),
  category: z.string().trim().min(1).max(60),
  identifier: z.string().trim().max(80).optional(),
  ownerType: ownerTypeEnum.optional(),
  ownerName: z.string().trim().max(160).optional(),
  custodianName: z.string().trim().max(160).optional(),
  useAuthority: z.string().trim().max(300).optional(),
  ownershipEvidence: z.string().trim().max(1000).optional(),
  notes: z.string().trim().max(1000).optional()
});

async function locationForWrite(actor: Actor, locationId: string, orgId: string) {
  const location = requireFound(
    await prisma.location.findFirst({
      where: { id: locationId, division: { orgId } },
      select: { id: true, divisionId: true }
    }),
    "Location not found."
  );
  await assertDivisionAccess(actor, location.divisionId, "WRITE");
  return location;
}

async function assertAssetDivisionAccess(
  actor: Actor,
  asset: { divisionId: string | null; location: { divisionId: string } | null },
  level: "READ" | "WRITE" = "READ"
) {
  if (asset.divisionId) await assertDivisionAccess(actor, asset.divisionId, level);
  if (asset.location?.divisionId) await assertDivisionAccess(actor, asset.location.divisionId, level);
}

export async function createAsset(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "asset:write")) throw new ApiError(403, "You are not allowed to record assets.");
  const data = assetInput.parse(input);
  const orgId = await actorOrgId(actor);
  if (data.divisionId) await assertDivisionAccess(actor, data.divisionId, "WRITE");
  const location = data.locationId ? await locationForWrite(actor, data.locationId, orgId) : null;
  if (location && data.divisionId && location.divisionId !== data.divisionId) {
    throw new ApiError(400, "The location belongs to another division.");
  }
  const divisionId = data.divisionId ?? location?.divisionId;
  if (data.ownerType === "CHURCH" && !data.ownerName) {
    throw new ApiError(400, "Name the church body that owns this asset.");
  }

  return withAudit(
    (tx) =>
      tx.asset.create({
        data: {
          orgId,
          divisionId,
          locationId: data.locationId,
          name: data.name,
          category: data.category,
          identifier: data.identifier,
          ownerType: data.ownerType ?? "UNKNOWN",
          ownerName: data.ownerName,
          custodianName: data.custodianName,
          useAuthority: data.useAuthority,
          ownershipEvidence: data.ownershipEvidence,
          notes: data.notes,
          createdById: actor.id,
          verificationStatus: "PENDING"
        }
      }),
    (asset) => ({
      actorId: actor.id,
      action: "asset.create",
      entityType: "Asset",
      entityId: asset.id,
      divisionId: asset.divisionId,
      context: { name: asset.name, ownerType: asset.ownerType, verificationStatus: asset.verificationStatus }
    })
  );
}

export const assetUpdateInput = assetInput.partial().extend({
  verificationStatus: z.enum(["PENDING", "VERIFIED", "DISPUTED"]).optional()
});

export async function updateAsset(actor: Actor, assetId: string, input: unknown) {
  if (!hasCapability(actor, "asset:write")) throw new ApiError(403, "You are not allowed to change assets.");
  const orgId = await actorOrgId(actor);
  const asset = requireFound(
    await prisma.asset.findFirst({
      where: { id: assetId, orgId },
      include: { location: { select: { divisionId: true } } }
    }),
    "Asset not found."
  );
  await assertAssetDivisionAccess(actor, asset, "WRITE");
  const data = assetUpdateInput.parse(input);
  if (data.verificationStatus && !hasCapability(actor, "asset:verify")) {
    throw new ApiError(403, "Only management can verify ownership.");
  }
  if (data.divisionId !== undefined && data.divisionId !== asset.divisionId) {
    throw new ApiError(400, "Changing an asset's division is not supported.");
  }
  const location = data.locationId ? await locationForWrite(actor, data.locationId, orgId) : null;
  const targetDivisionId = asset.divisionId ?? location?.divisionId ?? null;
  if (location && targetDivisionId && location.divisionId !== targetDivisionId) {
    throw new ApiError(400, "The location belongs to another division.");
  }

  const ownershipChanged =
    (data.ownerType !== undefined && data.ownerType !== asset.ownerType) ||
    (data.ownerName !== undefined && data.ownerName !== asset.ownerName) ||
    (data.ownershipEvidence !== undefined && data.ownershipEvidence !== asset.ownershipEvidence);

  return withAudit(
    (tx) =>
      tx.asset.update({
        where: { id: asset.id },
        data: {
          divisionId: targetDivisionId,
          locationId: data.locationId,
          name: data.name,
          category: data.category,
          identifier: data.identifier,
          ownerType: data.ownerType,
          ownerName: data.ownerName,
          custodianName: data.custodianName,
          useAuthority: data.useAuthority,
          ownershipEvidence: data.ownershipEvidence,
          notes: data.notes,
          verificationStatus: data.verificationStatus ?? (ownershipChanged ? "PENDING" : undefined)
        }
      }),
    (updated) => ({
      actorId: actor.id,
      action: "asset.update",
      entityType: "Asset",
      entityId: updated.id,
      divisionId: updated.divisionId,
      context: { fields: Object.keys(data), ownershipChanged }
    })
  );
}

export const verificationInput = z.object({
  verificationStatus: z.enum(["VERIFIED", "DISPUTED", "PENDING"]),
  note: z.string().trim().max(1000).optional()
});

export async function verifyAsset(actor: Actor, assetId: string, input: unknown) {
  if (isReadOnly(actor)) throw new ApiError(403, "The EXECUTIVE role is read-only.");
  if (!hasCapability(actor, "asset:verify")) throw new ApiError(403, "Only management can verify ownership.");
  const data = verificationInput.parse(input);
  if (data.verificationStatus !== "PENDING" && !data.note) {
    throw new ApiError(400, "Record the evidence used for this decision.");
  }
  const orgId = await actorOrgId(actor);
  const asset = requireFound(
    await prisma.asset.findFirst({
      where: { id: assetId, orgId },
      include: { location: { select: { divisionId: true } } }
    }),
    "Asset not found."
  );
  await assertAssetDivisionAccess(actor, asset, "WRITE");
  return withAudit(
    (tx) => tx.asset.update({ where: { id: asset.id }, data: { verificationStatus: data.verificationStatus } }),
    (updated) => ({
      actorId: actor.id,
      action: "asset.verify",
      entityType: "Asset",
      entityId: asset.id,
      divisionId: asset.divisionId,
      context: { verificationStatus: updated.verificationStatus, note: data.note ?? null }
    })
  );
}

export const agreementInput = z.object({
  assetId: z.string().min(1),
  counterparty: z.string().trim().min(1).max(160),
  terms: z.string().trim().max(2000).optional(),
  startsOn: z.string().optional(),
  endsOn: z.string().optional()
});

export async function createAgreement(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "asset:write")) throw new ApiError(403, "You are not allowed to record agreements.");
  const data = agreementInput.parse(input);
  const orgId = await actorOrgId(actor);
  const asset = requireFound(
    await prisma.asset.findFirst({
      where: { id: data.assetId, orgId },
      include: { location: { select: { divisionId: true } } }
    }),
    "Asset not found."
  );
  await assertAssetDivisionAccess(actor, asset, "WRITE");
  return withAudit(
    (tx) =>
      tx.assetUseAgreement.create({
        data: {
          assetId: asset.id,
          counterparty: data.counterparty,
          terms: data.terms,
          startsOn: data.startsOn ? parseDate(data.startsOn, "startsOn") : null,
          endsOn: data.endsOn ? parseDate(data.endsOn, "endsOn") : null
        }
      }),
    (agreement) => ({
      actorId: actor.id,
      action: "asset.agreement.create",
      entityType: "AssetUseAgreement",
      entityId: agreement.id,
      divisionId: asset.divisionId,
      context: { assetId: asset.id, counterparty: agreement.counterparty }
    })
  );
}

export const assetFilter = z.object({
  divisionId: z.string().optional(),
  ownerType: ownerTypeEnum.optional(),
  verificationStatus: z.enum(["PENDING", "VERIFIED", "DISPUTED"]).optional(),
  search: z.string().trim().max(80).optional()
});

export async function listAssets(actor: Actor, filter: unknown = {}) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to view assets.");
  const data = assetFilter.parse(filter);
  const orgId = await actorOrgId(actor);
  const ids = await visibleDivisionIds(actor);
  if (data.divisionId) await assertDivisionAccess(actor, data.divisionId, "READ");
  const locationScope = ids === null ? {} : { OR: [{ locationId: null }, { location: { divisionId: { in: ids } } }] };
  const scope = data.divisionId
    ? { AND: [{ divisionId: data.divisionId }, locationScope] }
    : hasOrgWideAccess(actor)
      ? {}
      : { AND: [{ OR: [{ divisionId: { in: ids ?? [] } }, { divisionId: null }] }, locationScope] };
  const assets = await prisma.asset.findMany({
    where: {
      orgId,
      ...scope,
      ...(data.ownerType ? { ownerType: data.ownerType } : {}),
      ...(data.verificationStatus ? { verificationStatus: data.verificationStatus } : {}),
      ...(data.search ? { name: { contains: data.search, mode: "insensitive" } } : {})
    },
    orderBy: { createdAt: "desc" },
    include: { division: { select: { id: true, name: true } }, location: true, agreements: true }
  });
  return assets.map((asset) => {
    const locationVisible = Boolean(
      asset.location && (ids === null || ids.includes(asset.location.divisionId))
    );
    return {
      ...asset,
      locationId: locationVisible ? asset.locationId : null,
      location: locationVisible ? asset.location : null
    };
  });
}
