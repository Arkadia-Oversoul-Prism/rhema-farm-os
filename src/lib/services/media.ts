import { prisma } from "../db";
import { ApiError } from "../errors";
import { withAudit } from "../audit";
import { actorOrgId, assertDivisionAccess } from "../access";
import { hasCapability, isReadOnly, type Actor } from "../permissions";
import { requireFound } from "./common";
import { deleteStored, readStored, saveUpload } from "../storage";

export async function createMedia(actor: Actor, file: File | null, divisionId?: string | null) {
  if (isReadOnly(actor)) throw new ApiError(403, "The EXECUTIVE role is read-only.");
  if (!file || typeof file === "string") throw new ApiError(400, "Attach a file to upload.");
  const orgId = await actorOrgId(actor);
  if (divisionId) {
    await assertDivisionAccess(actor, divisionId, "WRITE");
  } else if (!hasCapability(actor, "org:manage")) {
    throw new ApiError(403, "Attach evidence to a division you work in.");
  }

  const stored = await saveUpload(file);
  try {
    return await withAudit(
      (tx) =>
        tx.media.create({
          data: {
            orgId,
            filename: stored.filename,
            mimeType: stored.mimeType,
            size: stored.size,
            storageKey: stored.storageKey,
            kind: stored.mimeType === "application/pdf" ? "DOCUMENT" : "PHOTO",
            divisionId: divisionId ?? null,
            uploadedById: actor.id
          }
        }),
      (media) => ({
        actorId: actor.id,
        action: "media.upload",
        entityType: "Media",
        entityId: media.id,
        divisionId: media.divisionId,
        context: { mimeType: media.mimeType, size: media.size }
      })
    );
  } catch (error) {
    await deleteStored(stored.storageKey).catch(() => undefined);
    throw error;
  }
}

export async function getMedia(actor: Actor, mediaId: string) {
  const media = requireFound(
    await prisma.media.findFirst({ where: { id: mediaId, orgId: await actorOrgId(actor) } }),
    "Media not found."
  );
  if (media.divisionId) {
    await assertDivisionAccess(actor, media.divisionId, "READ");
  } else if (media.uploadedById !== actor.id && !hasCapability(actor, "audit:read")) {
    throw new ApiError(403, "You are not allowed to view this file.");
  }
  const buffer = await readStored(media.storageKey);
  return { media, buffer };
}
