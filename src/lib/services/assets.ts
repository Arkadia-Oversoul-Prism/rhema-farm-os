import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { withAudit } from "../audit";
import {
  assertDivisionAccess,
  divisionScope,
  resolveRecordDivision,
  visibleDivisionIds,
  withOrgWideRows
} from "../access";
import { hasCapability, type Actor } from "../permissions";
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

export async function createAsset(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "asset:write")) throw new ApiError(403, "You are not allowed to record assets.");
  const data = assetInput.parse(input);
  const divisionId = await resolveRecordDivision(actor, data.divisionId, "WRITE");
  if (data.locationId) {
    const location = requireFound(await prisma.location.findUnique({ where: { id: data.locationId } }), "Location not found.");
    if (divisionId && location.divisionId !== divisionId) {
      throw new ApiError(400, "The location belongs to another division.");
    }
  }
  if (data.ownerType === "CHURCH" && !data.ownerName) {
    throw new ApiError(400, "Name the church body that owns this asset.");
  }

  return withAudit(
    (tx) =>
      tx.asset.create({
        data: {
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
  const asset = requireFound(await prisma.asset.findUnique({ where: { id: assetId } }), "Asset not found.");
  if (asset.divisionId) await assertDivisionAccess(actor, asset.divisionId, "WRITE");
  const data = assetUpdateInput.parse(input);

  if (data.verificationStatus && !hasCapability(actor, "asset:verify")) {
    throw new ApiError(403, "Only management can verify ownership.");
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
  if (!hasCapability(actor, "asset:verify")) throw new ApiError(403, "Only management can verify ownership.");
  const data = verificationInput.parse(input);
  if (data.verificationStatus !== "PENDING" && !data.note) {
    throw new ApiError(400, "Record the evidence used for this decision.");
  }
  const asset = requireFound(await prisma.asset.findUnique({ where: { id: assetId } }), "Asset not found.");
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
  const asset = requireFound(await prisma.asset.findUnique({ where: { id: data.assetId } }), "Asset not found.");
  if (asset.divisionId) await assertDivisionAccess(actor, asset.divisionId, "WRITE");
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
  const ids = await visibleDivisionIds(actor);
  if (data.divisionId) await assertDivisionAccess(actor, data.divisionId, "READ");
  return prisma.asset.findMany({
    where: {
      ...(data.divisionId ? { divisionId: data.divisionId } : withOrgWideRows(ids)),
      ...(data.ownerType ? { ownerType: data.ownerType } : {}),
      ...(data.verificationStatus ? { verificationStatus: data.verificationStatus } : {}),
      ...(data.search ? { name: { contains: data.search, mode: "insensitive" } } : {})
    },
    orderBy: { createdAt: "desc" },
    include: { division: { select: { id: true, name: true } }, location: true, agreements: true }
  });
}
