import { Prisma, type HistoricalImportBatch } from "@prisma/client";
import { prisma } from "../db";
import { recordAudit } from "../audit";
import { ApiError } from "../errors";
import { hasCapability, type Actor } from "../permissions";
import {
  analyseReconstructionPackage,
  RECON_DATASETS,
  type ReconAnalysis,
  type SourceFile
} from "../historical-import";
import { withSerializable } from "./common";

export type HistoricalImportResult = {
  batch: HistoricalImportBatch;
  reused: boolean;
};

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

export async function sourceFilesFromFormData(form: FormData): Promise<SourceFile[]> {
  const files = form
    .getAll("files")
    .filter((value): value is File => typeof value !== "string" && "arrayBuffer" in value);
  if (files.length === 0) throw new ApiError(400, "Select the reconstruction CSV files.");
  if (files.length > 20) throw new ApiError(400, "Too many files were attached.");
  let total = 0;
  return Promise.all(
    files.map(async (file) => {
      if (file.size > MAX_FILE_BYTES) throw new ApiError(400, `${file.name} is larger than 5 MB.`);
      total += file.size;
      if (total > MAX_TOTAL_BYTES) throw new ApiError(400, "The package is larger than 20 MB.");
      return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) };
    })
  );
}

function requireCapability(actor: Actor, capability: "ops:write" | "ops:read" | "user:manage"): void {
  if (!hasCapability(actor, capability)) {
    throw new ApiError(403, "You do not have permission to perform this action.");
  }
}

function json(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

function itemData(batchId: string, analysis: ReconAnalysis): Prisma.HistoricalImportItemCreateManyInput[] {
  return analysis.items.map((item) => ({
    batchId,
    reconId: item.reconId,
    dataset: item.dataset,
    recordType: item.recordType,
    classification: item.classification,
    importKey: item.importKey,
    potentialDestination: item.potentialDestination,
    humanConfirmationRequired: item.humanConfirmationRequired,
    sourceClass: item.sourceClass,
    confidence: item.confidence,
    reconciliationStatus: item.reconciliationStatus,
    reconciliationRef: item.reconciliationRef,
    missingFields: json(item.missingFields),
    conflicts: json(item.conflicts),
    sourceData: json(item.sourceData)
  }));
}

export async function previewHistoricalImport(
  actor: Actor,
  input: { packageName: string; files: SourceFile[] }
): Promise<HistoricalImportResult> {
  requireCapability(actor, "ops:write");
  const packageName = input.packageName.trim();
  if (packageName.length === 0 || packageName.length > 120) {
    throw new ApiError(400, "The package name must be between 1 and 120 characters.");
  }
  let analysis: ReconAnalysis;
  try {
    analysis = analyseReconstructionPackage(input.files);
  } catch (error) {
    throw new ApiError(400, error instanceof Error ? error.message : "The reconstruction package is invalid.");
  }

  const existing = await prisma.historicalImportBatch.findUnique({
    where: { sourceChecksum: analysis.sourceChecksum }
  });
  if (existing) return { batch: existing, reused: true };

  try {
    const batch = await withSerializable(async (tx) => {
      const created = await tx.historicalImportBatch.create({
        data: {
          sourcePackage: packageName,
          sourceChecksum: analysis.sourceChecksum,
          sourceFiles: json(analysis.sourceFiles),
          counts: json(analysis.counts),
          recordCount: analysis.counts.total,
          createdById: actor.id
        }
      });
      await tx.historicalImportItem.createMany({ data: itemData(created.id, analysis) });
      await recordAudit(
        {
          actorId: actor.id,
          action: "historical_import.preview",
          entityType: "HistoricalImportBatch",
          entityId: created.id,
          context: {
            sourcePackage: packageName,
            sourceChecksum: analysis.sourceChecksum,
            recordCount: analysis.counts.total,
            counts: analysis.counts
          }
        },
        tx
      );
      return created;
    });
    return { batch, reused: false };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const raced = await prisma.historicalImportBatch.findUnique({
        where: { sourceChecksum: analysis.sourceChecksum }
      });
      if (raced) return { batch: raced, reused: true };
    }
    throw error;
  }
}

export async function approveHistoricalImport(actor: Actor, batchId: string) {
  requireCapability(actor, "user:manage");
  if (!batchId) throw new ApiError(400, "Batch is required.");

  return withSerializable(async (tx) => {
    const batch = await tx.historicalImportBatch.findUnique({ where: { id: batchId } });
    if (!batch) throw new ApiError(404, "Import batch not found.");
    if (batch.status === "REJECTED") throw new ApiError(409, "A rejected batch cannot be approved.");
    if (batch.status === "APPROVED" || batch.status === "EXECUTED") return batch;

    const updated = await tx.historicalImportBatch.update({
      where: { id: batchId },
      data: { status: "APPROVED", approvedById: actor.id, approvedAt: new Date() }
    });
    await recordAudit(
      {
        actorId: actor.id,
        action: "historical_import.approve",
        entityType: "HistoricalImportBatch",
        entityId: batchId,
        context: {
          sourcePackage: batch.sourcePackage,
          sourceChecksum: batch.sourceChecksum,
          recordCount: batch.recordCount
        }
      },
      tx
    );
    return updated;
  });
}

export async function executeHistoricalImport(actor: Actor, batchId: string) {
  requireCapability(actor, "user:manage");
  if (!batchId) throw new ApiError(400, "Batch is required.");

  return withSerializable(async (tx) => {
    const batch = await tx.historicalImportBatch.findUnique({
      where: { id: batchId },
      include: { items: { orderBy: { reconId: "asc" } } }
    });
    if (!batch) throw new ApiError(404, "Import batch not found.");
    if (batch.status === "PREVIEWED") throw new ApiError(409, "The batch must be approved before execution.");
    if (batch.status === "REJECTED") throw new ApiError(409, "A rejected batch cannot be executed.");

    if (batch.status === "EXECUTED") {
      return { batch, accepted: 0, skipped: batch.recordCount, alreadyExecuted: true };
    }

    const created = await tx.historicalReconstructionRecord.createMany({
      data: batch.items.map((item) => ({
        batchId: item.batchId,
        reconId: item.reconId,
        dataset: item.dataset,
        recordType: item.recordType,
        classification: item.classification,
        importKey: item.importKey,
        potentialDestination: item.potentialDestination,
        humanConfirmationRequired: item.humanConfirmationRequired,
        sourceClass: item.sourceClass,
        confidence: item.confidence,
        reconciliationStatus: item.reconciliationStatus,
        reconciliationRef: item.reconciliationRef,
        missingFields: item.missingFields as Prisma.InputJsonValue,
        conflicts: item.conflicts as Prisma.InputJsonValue,
        sourceData: item.sourceData as Prisma.InputJsonValue
      })),
      skipDuplicates: true
    });
    const accepted = created.count;
    const skipped = batch.items.length - accepted;
    const counts = { ...(batch.counts as Record<string, unknown>), accepted, skipped };
    const updated = await tx.historicalImportBatch.update({
      where: { id: batchId },
      data: {
        status: "EXECUTED",
        executedById: actor.id,
        executedAt: new Date(),
        counts: json(counts)
      }
    });
    await recordAudit(
      {
        actorId: actor.id,
        action: "historical_import.execute",
        entityType: "HistoricalImportBatch",
        entityId: batchId,
        context: {
          sourcePackage: batch.sourcePackage,
          sourceChecksum: batch.sourceChecksum,
          accepted,
          skipped,
          recordCount: batch.recordCount
        }
      },
      tx
    );
    return { batch: updated, accepted, skipped, alreadyExecuted: false };
  });
}

export async function listHistoricalImportBatches(actor: Actor) {
  requireCapability(actor, "user:manage");
  return prisma.historicalImportBatch.findMany({
    orderBy: { createdAt: "desc" },
    take: 50,
    include: { _count: { select: { items: true, records: true } } }
  });
}

export async function getHistoricalImportBatch(actor: Actor, batchId: string) {
  requireCapability(actor, "user:manage");
  const batch = await prisma.historicalImportBatch.findUnique({
    where: { id: batchId },
    include: {
      items: { orderBy: { reconId: "asc" } },
      _count: { select: { records: true } }
    }
  });
  if (!batch) throw new ApiError(404, "Import batch not found.");
  return batch;
}

export async function listHistoricalReconstructionRecords(
  actor: Actor,
  filter: { dataset?: string; limit?: number } = {}
) {
  requireCapability(actor, "ops:read");
  const requested = Number.isFinite(filter.limit) ? Number(filter.limit) : 25;
  const limit = Math.min(Math.max(requested, 1), 100);
  if (filter.dataset && !RECON_DATASETS.some((item) => item.dataset === filter.dataset)) {
    throw new ApiError(400, "Unknown reconstruction dataset.");
  }
  return prisma.historicalReconstructionRecord.findMany({
    where: filter.dataset ? { dataset: filter.dataset } : {},
    orderBy: [{ importedAt: "desc" }, { reconId: "asc" }],
    take: limit
  });
}

export type ReconstructionSource = Record<string, string>;

export function reconstructionSource(record: { sourceData: Prisma.JsonValue }): ReconstructionSource {
  const data = record.sourceData;
  return data && typeof data === "object" && !Array.isArray(data) ? (data as ReconstructionSource) : {};
}
