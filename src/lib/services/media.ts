import { prisma } from "../db";
import { ApiError } from "../errors";
import { recordAudit, withAudit } from "../audit";
import { assertDivisionAccess } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { requireFound, withSerializable } from "./common";
import { deleteStored, readStored, saveUpload } from "../storage";

export async function createMedia(actor: Actor, file: File | null, divisionId?: string | null) {
  if (!file || typeof file === "string") throw new ApiError(400, "Attach a file to upload.");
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
  const media = requireFound(await prisma.media.findUnique({ where: { id: mediaId } }), "Media not found.");
  if (media.divisionId) {
    await assertDivisionAccess(actor, media.divisionId, "READ");
  } else if (media.uploadedById !== actor.id && !hasCapability(actor, "audit:read")) {
    throw new ApiError(403, "You are not allowed to view this file.");
  }
  const buffer = await readStored(media.storageKey);
  return { media, buffer };
}

/**
 * Removes a staged upload that was never attached to a record. Linked media is
 * refused so operational evidence is never destroyed by a cleanup retry.
 */
export async function discardMedia(actor: Actor, mediaId: string) {
  const media = await withSerializable(async (tx) => {
    const row = requireFound(
      await tx.media.findUnique({
        where: { id: mediaId },
        include: { _count: { select: { dailyReports: true, transactions: true, incidents: true } } }
      }),
      "Media not found."
    );
    if (row.uploadedById !== actor.id) throw new ApiError(403, "You can only discard files you uploaded.");
    if (row.divisionId) await assertDivisionAccess(actor, row.divisionId, "WRITE");
    if (row._count.dailyReports > 0 || row._count.transactions > 0 || row._count.incidents > 0) {
      throw new ApiError(409, "This attachment is already linked to a record and cannot be discarded.");
    }
    await tx.media.delete({ where: { id: row.id } });
    await recordAudit(
      {
        actorId: actor.id,
        action: "media.discard",
        entityType: "Media",
        entityId: row.id,
        divisionId: row.divisionId,
        context: { reason: "unlinked upload cleanup" }
      },
      tx
    );
    return row;
  });
  await deleteStored(media.storageKey).catch(() => undefined);
  return { id: media.id };
}
