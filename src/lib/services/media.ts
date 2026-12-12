import { prisma } from "../db";
import { ApiError } from "../errors";
import { recordAudit } from "../audit";
import { assertDivisionAccess } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { requireFound } from "./common";
import { readStored, saveUpload } from "../storage";

export async function createMedia(actor: Actor, file: File | null, divisionId?: string | null) {
  if (!file || typeof file === "string") throw new ApiError(400, "Attach a file to upload.");
  if (divisionId) {
    await assertDivisionAccess(actor, divisionId, "WRITE");
  } else if (!hasCapability(actor, "org:manage")) {
    throw new ApiError(403, "Attach evidence to a division you work in.");
  }

  const stored = await saveUpload(file);
  const media = await prisma.media.create({
    data: {
      filename: stored.filename,
      mimeType: stored.mimeType,
      size: stored.size,
      storageKey: stored.storageKey,
      kind: stored.mimeType === "application/pdf" ? "DOCUMENT" : "PHOTO",
      divisionId: divisionId ?? null,
      uploadedById: actor.id
    }
  });
  await recordAudit({
    actorId: actor.id,
    action: "media.upload",
    entityType: "Media",
    entityId: media.id,
    divisionId: media.divisionId,
    context: { mimeType: media.mimeType, size: media.size }
  });
  return media;
}

export async function getMedia(actor: Actor, mediaId: string) {
  const media = requireFound(await prisma.media.findUnique({ where: { id: mediaId } }), "Media not found.");
  if (media.divisionId) {
    await assertDivisionAccess(actor, media.divisionId, "READ");
  } else if (media.uploadedById !== actor.id && !hasCapability(actor, "audit:read")) {
    throw new ApiError(403, "You are not allowed to view this file.");
  }
  const buffer = await readStored(media.storageKey);
  return { media, buffer };
}
