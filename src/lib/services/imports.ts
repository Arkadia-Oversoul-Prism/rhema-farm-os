import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { recordAudit, withAudit } from "../audit";
import { withTransaction } from "../transaction";
import { assertDivisionAccess, userCanAccessDivision } from "../access";
import { hasCapability, isReadOnly, type Actor } from "../permissions";
import { requireFound } from "./common";
import { entity } from "../ai/entities";
import { importSpec } from "../ai/import-specs";
import { inspectWorkbook, normalizeRow, readSheetRows, resolveMapping } from "../ai/workbook";
import { previewHash, sha256, stableStringify } from "../ai/tokens";
import {
  CREATE_ACTION,
  UPDATE_ACTION,
  createPendingOperation,
  describePendingOperation,
  dryRun,
  summarize,
  type OperationInput,
  type PreviewRow
} from "./ai";
import { deleteImportFile, readImportFile, saveImportFile } from "../ai/import-storage";

function jsonSafe(value: unknown): Prisma.InputJsonValue {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(jsonSafe) as Prisma.InputJsonValue;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .map(([key, entry]) => [key, jsonSafe(entry)])
    ) as Prisma.InputJsonValue;
  }
  if (typeof value === "bigint") return value.toString();
  if (value === undefined) return {} as Prisma.InputJsonValue;
  return value as Prisma.InputJsonValue;
}

async function actorOrgId(actor: Actor): Promise<string> {
  const user = requireFound(await prisma.user.findUnique({ where: { id: actor.id } }), "Account not found.");
  return user.orgId;
}

const stageInput = z.object({
  entity: z.string().min(1),
  filename: z.string().min(1).max(200),
  idempotencyKey: z.string().min(8).max(200),
  divisionId: z.string().min(1).optional()
});

export async function stageImportBatch(
  actor: Actor,
  file: Buffer,
  input: unknown,
  orgId?: string,
  source = "web",
  client?: { id: string; name: string; trusted: boolean } | null
) {
  if (isReadOnly(actor)) throw new ApiError(403, "The EXECUTIVE role is read-only.");
  const data = stageInput.parse(input);
  const spec = importSpec(data.entity);
  const definition = entity(spec.entity);
  if (!definition.importable) throw new ApiError(400, "This entity cannot be imported.");
  const actorOrg = await actorOrgId(actor);
  const org = orgId ?? actorOrg;
  if (org !== actorOrg) {
    throw new ApiError(403, "The import belongs to another organisation.");
  }
  if (data.divisionId) await assertDivisionAccess(actor, data.divisionId, "WRITE");

  const existing = await prisma.aiImportBatch.findUnique({ where: { idempotencyKey: data.idempotencyKey } });
  if (existing) {
    if (existing.userId !== actor.id || existing.orgId !== org) {
      throw new ApiError(409, "That import idempotency key belongs to another upload.");
    }
    return { batch: existing, replay: true };
  }

  // Reject unusable workbooks before creating a permanent batch or file.
  await inspectWorkbook(file);
  const stored = await saveImportFile(file, data.filename);
  const fileHash = sha256(file);
  try {
    const batch = await withAudit(
      (tx) =>
        tx.aiImportBatch.create({
          data: {
            orgId: org,
            userId: actor.id,
            divisionId: data.divisionId ?? null,
            entityName: spec.entity,
            originalFilename: stored.filename,
            storageKey: stored.storageKey,
            fileHash,
            fileSize: file.length,
            idempotencyKey: data.idempotencyKey
          }
        }),
      (created) => ({
        actorId: actor.id,
        action: "ai.import.stage",
        entityType: "AiImportBatch",
        entityId: created.id,
        divisionId: created.divisionId,
        source,
        context: {
          orgId: created.orgId,
          filename: created.originalFilename,
          fileHash,
          fileSize: created.fileSize,
          entityName: created.entityName,
          aiClientId: client?.id ?? null,
          aiClientName: client?.name ?? null,
          aiClientTrusted: client?.trusted ?? null
        }
      })
    );
    return { batch, replay: false };
  } catch (error) {
    await deleteImportFile(stored.storageKey).catch(() => undefined);
    throw error;
  }
}

async function loadBatch(actor: Actor, batchId: string) {
  const batch = requireFound(await prisma.aiImportBatch.findUnique({ where: { id: batchId } }), "Import batch not found.");
  if (batch.orgId !== (await actorOrgId(actor))) {
    throw new ApiError(403, "This import belongs to another organisation.");
  }
  if (batch.userId !== actor.id && !hasCapability(actor, "audit:read")) {
    throw new ApiError(403, "You cannot access another account's import.");
  }
  return batch;
}

export async function inspectImportBatch(actor: Actor, batchId: string) {
  const batch = await loadBatch(actor, batchId);
  const buffer = await readImportFile(batch.storageKey);
  let inspection;
  try {
    inspection = await inspectWorkbook(buffer);
    if (["STAGED", "INSPECTED", "FAILED"].includes(batch.status)) {
      await withAudit(
        (tx) => tx.aiImportBatch.update({ where: { id: batch.id }, data: { status: "INSPECTED", error: null } }),
        (updated) => ({
          actorId: actor.id,
          action: "ai.import.inspect",
          entityType: "AiImportBatch",
          entityId: updated.id,
          divisionId: updated.divisionId,
          context: { status: updated.status }
        })
      );
    }
  } catch (error) {
    if (["STAGED", "INSPECTED", "FAILED"].includes(batch.status)) {
      const message = error instanceof Error ? error.message : "Workbook inspection failed.";
      await withAudit(
        (tx) => tx.aiImportBatch.update({ where: { id: batch.id }, data: { status: "FAILED", error: message } }),
        (updated) => ({
          actorId: actor.id,
          action: "ai.import.inspect",
          entityType: "AiImportBatch",
          entityId: updated.id,
          divisionId: updated.divisionId,
          context: { status: updated.status, error: message }
        })
      );
    }
    throw error;
  }
  return {
    batch: {
      id: batch.id,
      status: batch.status,
      originalFilename: batch.originalFilename,
      fileHash: batch.fileHash,
      fileSize: batch.fileSize,
      createdAt: batch.createdAt.toISOString()
    },
    sheets: inspection.sheets
  };
}

const prepareInput = z.object({
  batchId: z.string().min(1),
  sheetName: z.string().min(1),
  mapping: z.record(z.string(), z.string()),
  mode: z.enum(["create_only", "upsert"]).optional(),
  idempotencyKey: z.string().min(8).max(200).optional()
});

type Lookups = {
  orgId: string;
  divisions: Map<string, { id: string; code: string }>;
};

function normalizeKey(value: unknown): string {
  return String(value ?? "").trim().toUpperCase();
}

async function buildServiceValues(
  entityName: string,
  values: Record<string, unknown>,
  lookups: Lookups,
  errors: string[]
): Promise<Record<string, unknown> | null> {
  const divisionCode = values.divisionCode ? normalizeKey(values.divisionCode) : undefined;
  const division = divisionCode ? lookups.divisions.get(divisionCode) : undefined;
  if (divisionCode && !division) {
    errors.push(`Division code "${values.divisionCode}" does not exist.`);
    return null;
  }
  const spec = importSpec(entityName);
  if (spec.divisionBound && !division) {
    errors.push("divisionCode is required.");
    return null;
  }
  let locationId: string | undefined;
  if (values.locationName && division) {
    const location = await prisma.location.findFirst({
      where: { divisionId: division.id, name: { equals: String(values.locationName), mode: "insensitive" } }
    });
    if (!location) {
      errors.push(`Location "${values.locationName}" was not found in ${division.code}.`);
      return null;
    }
    locationId = location.id;
  }
  let supplierId: string | undefined;
  if (values.supplierName) {
    const supplier = await prisma.supplier.findFirst({
      where: { orgId: lookups.orgId, name: { equals: String(values.supplierName), mode: "insensitive" } }
    });
    if (!supplier) {
      errors.push(`Supplier "${values.supplierName}" was not found.`);
      return null;
    }
    supplierId = supplier.id;
  }
  let assignedToId: string | undefined;
  if (values.assignedToEmail) {
    const user = await prisma.user.findFirst({
      where: {
        orgId: lookups.orgId,
        email: String(values.assignedToEmail).trim().toLowerCase(),
        isActive: true
      },
      select: { id: true }
    });
    if (!user) {
      errors.push(`Account "${values.assignedToEmail}" was not found.`);
      return null;
    }
    if (!division || !(await userCanAccessDivision(user.id, division.id, "WRITE"))) {
      errors.push(`Account "${values.assignedToEmail}" does not have write access to ${division?.code ?? "this division"}.`);
      return null;
    }
    assignedToId = user.id;
  }

  switch (entityName) {
    case "animal":
      return {
        divisionId: division!.id,
        locationId,
        tag: values.tag,
        species: values.species,
        sex: values.sex,
        status: values.status,
        dateOfBirth: values.dateOfBirth,
        breedName: values.breedName,
        name: values.name,
        forSale: values.forSale,
        price: values.price,
        ownerType: values.ownerType,
        ownerName: values.ownerName,
        custodianName: values.custodianName,
        notes: values.notes
      };
    case "animal_group":
      return {
        divisionId: division!.id,
        locationId,
        label: values.label,
        species: values.species,
        count: values.count,
        avgWeightKg: values.avgWeightKg,
        pricePerUnit: values.pricePerUnit,
        availableForSale: values.availableForSale,
        breedName: values.breedName,
        notes: values.notes
      };
    case "ingredient":
      return {
        name: values.name,
        unit: values.unit,
        reorderLevel: values.reorderLevel,
        supplierId,
        notes: values.notes
      };
    case "customer":
      return {
        name: values.name,
        phone: values.phone,
        email: values.email,
        address: values.address,
        notes: values.notes
      };
    case "asset":
      return {
        divisionId: division!.id,
        locationId,
        name: values.name,
        category: values.category,
        identifier: values.identifier,
        ownerType: values.ownerType,
        ownerName: values.ownerName,
        custodianName: values.custodianName,
        useAuthority: values.useAuthority,
        ownershipEvidence: values.ownershipEvidence,
        notes: values.notes
      };
    case "task":
      return {
        divisionId: division!.id,
        title: values.title,
        description: values.description,
        dueAt: values.dueAt,
        assignedToId
      };
    default:
      errors.push(`The entity "${entityName}" is not importable.`);
      return null;
  }
}

async function findExisting(entityName: string, values: Record<string, unknown>, orgId: string) {
  switch (entityName) {
    case "animal":
      return prisma.animal.findUnique({
        where: { divisionId_tag: { divisionId: String(values.divisionId), tag: String(values.tag) } }
      });
    case "animal_group":
      return prisma.animalGroup.findUnique({
        where: { divisionId_label: { divisionId: String(values.divisionId), label: String(values.label) } }
      });
    case "ingredient":
      return prisma.ingredient.findUnique({
        where: { orgId_name: { orgId, name: String(values.name) } }
      });
    case "customer": {
      const phone = values.phone ? String(values.phone) : null;
      return prisma.customer.findFirst({
        where: {
          orgId,
          name: { equals: String(values.name), mode: "insensitive" },
          ...(phone ? { phone } : {})
        }
      });
    }
    case "asset":
      return prisma.asset.findFirst({
        where: { division: { orgId }, divisionId: String(values.divisionId), name: { equals: String(values.name), mode: "insensitive" } }
      });
    case "task":
      return prisma.task.findFirst({
        where: { division: { orgId }, divisionId: String(values.divisionId), title: { equals: String(values.title), mode: "insensitive" } }
      });
    default:
      return null;
  }
}

function naturalKeyOf(entityName: string, values: Record<string, unknown>): string {
  const spec = importSpec(entityName);
  return spec.naturalKey
    .map((key) => `${key}=${key === "divisionCode" ? normalizeKey(values[key]) : String(values[key] ?? "").trim().toLowerCase()}`)
    .join("|");
}

export async function prepareImportBatch(
  actor: Actor,
  input: unknown,
  context: {
    orgId: string;
    clientId?: string | null;
    clientName?: string | null;
    clientTrusted?: boolean;
    grantId?: string | null;
    requestId: string;
    source: string;
  }
) {
  if (isReadOnly(actor)) throw new ApiError(403, "The EXECUTIVE role is read-only.");
  const data = prepareInput.parse(input);
  const batch = requireFound(await prisma.aiImportBatch.findUnique({ where: { id: data.batchId } }), "Import batch not found.");
  if (context.orgId !== (await actorOrgId(actor))) {
    throw new ApiError(403, "The import belongs to another organisation.");
  }
  if (batch.userId !== actor.id) throw new ApiError(403, "This import belongs to another account.");
  if (batch.orgId !== context.orgId) throw new ApiError(403, "This import belongs to another organisation.");

  const existingOperation = await prisma.aiPendingOperation.findUnique({ where: { importBatchId: batch.id } });
  if (batch.status === "COMMITTED" && existingOperation) {
    return describePendingOperation(existingOperation);
  }
  if (existingOperation && ["PENDING", "CONFIRMED"].includes(existingOperation.status)) {
    if (data.idempotencyKey && existingOperation.idempotencyKey === data.idempotencyKey) {
      return describePendingOperation(existingOperation);
    }
    throw new ApiError(409, "This import is already prepared. Confirm it, cancel it, or wait for it to expire.");
  }

  const definition = entity(batch.entityName);
  if (!definition.writeCapability) throw new ApiError(400, "This entity cannot be imported through AI.");

  const buffer = await readImportFile(batch.storageKey);
  const sheet = await readSheetRows(buffer, data.sheetName);
  const spec = importSpec(definition.name);
  const mapping = resolveMapping(spec, sheet.headers, data.mapping);
  const mode = data.mode ?? "create_only";
  const divisions = await prisma.division.findMany({
    where: { orgId: batch.orgId },
    select: { id: true, code: true }
  });
  const lookups: Lookups = {
    orgId: batch.orgId,
    divisions: new Map(divisions.map((division) => [normalizeKey(division.code), division]))
  };

  const rows: PreviewRow[] = [];
  const operations: OperationInput[] = [];
  const seen = new Set<string>();

  for (const [index, sheetRow] of sheet.rows.entries()) {
    const normalized = normalizeRow(spec, sheet.headers, sheetRow, mapping);
    const errors = [...normalized.errors];
    const serviceValues = await buildServiceValues(definition.name, normalized.values, lookups, errors);
    if (!serviceValues || errors.length > 0) {
      rows.push({
        index,
        entity: definition.name,
        action: CREATE_ACTION,
        status: "ERROR",
        rowNumber: sheetRow.rowNumber,
        sheetName: sheet.name,
        error: errors.join(" "),
        values: normalized.values
      });
      operations.push({ entity: definition.name, action: CREATE_ACTION, values: serviceValues ?? normalized.values });
      continue;
    }

    const key = naturalKeyOf(definition.name, normalized.values);
    if (seen.has(key)) {
      rows.push({
        index,
        entity: definition.name,
        action: CREATE_ACTION,
        status: "ERROR",
        rowNumber: sheetRow.rowNumber,
        sheetName: sheet.name,
        error: "This row repeats a record already present earlier in the workbook.",
        values: normalized.values
      });
      operations.push({ entity: definition.name, action: CREATE_ACTION, values: serviceValues });
      continue;
    }
    seen.add(key);

    try {
      const existing = await findExisting(definition.name, serviceValues, batch.orgId);
      if (existing) {
        if (mode === "create_only") {
          rows.push({
            index,
            entity: definition.name,
            action: CREATE_ACTION,
            status: "SKIP",
            rowNumber: sheetRow.rowNumber,
            sheetName: sheet.name,
            error: "A record with this key already exists. Use upsert mode to propose an update.",
            before: existing,
            values: serviceValues
          });
          operations.push({ entity: definition.name, action: CREATE_ACTION, values: serviceValues });
          continue;
        }
        if (!spec.updateSupported || !definition.update) {
          rows.push({
            index,
            entity: definition.name,
            action: UPDATE_ACTION,
            status: "SKIP",
            rowNumber: sheetRow.rowNumber,
            sheetName: sheet.name,
            error: "An existing record was found, but this entity cannot be updated through import.",
            before: existing,
            values: serviceValues
          });
          operations.push({ entity: definition.name, action: UPDATE_ACTION, id: existing.id, values: serviceValues });
          continue;
        }
        const updateValues = { ...serviceValues };
        delete updateValues.divisionId;
        const after = await dryRun(() => definition.update!(actor, existing.id, updateValues));
        rows.push({
          index,
          entity: definition.name,
          action: UPDATE_ACTION,
          id: existing.id,
          status: "UPDATE",
          rowNumber: sheetRow.rowNumber,
          sheetName: sheet.name,
          before: existing,
          after,
          values: updateValues
        });
        operations.push({ entity: definition.name, action: UPDATE_ACTION, id: existing.id, values: updateValues });
        continue;
      }

      const after = await dryRun(() => definition.create!(actor, serviceValues));
      rows.push({
        index,
        entity: definition.name,
        action: CREATE_ACTION,
        status: "CREATE",
        rowNumber: sheetRow.rowNumber,
        sheetName: sheet.name,
        after,
        values: serviceValues
      });
      operations.push({ entity: definition.name, action: CREATE_ACTION, values: serviceValues });
    } catch (error) {
      rows.push({
        index,
        entity: definition.name,
        action: CREATE_ACTION,
        status: "ERROR",
        rowNumber: sheetRow.rowNumber,
        sheetName: sheet.name,
        error: error instanceof ApiError ? error.message : "The row failed business validation.",
        values: serviceValues
      });
      operations.push({ entity: definition.name, action: CREATE_ACTION, values: serviceValues });
    }
  }

  const summary = summarize(rows);
  const hash = previewHash({ operations, rows, summary });

  const pending = await withTransaction(async (tx) => {
    await tx.aiImportRow.deleteMany({ where: { batchId: batch.id } });
    for (const row of rows) {
      const rawRow = sheet.rows.find((candidate) => candidate.rowNumber === row.rowNumber)?.raw ?? {};
      await tx.aiImportRow.create({
        data: {
          batchId: batch.id,
          rowNumber: row.rowNumber ?? 0,
          sheetName: row.sheetName ?? sheet.name,
          sourceHash: sha256(stableStringify(rawRow)),
          raw: jsonSafe(rawRow),
          normalized: jsonSafe(row.values ?? {}),
          status: row.status,
          entityType: row.entity,
          entityId: row.id ?? null,
          error: row.error ?? null
        }
      });
    }

    const operation = await createPendingOperation({
      kind: "import",
      operations,
      rows,
      summary,
      actor,
      orgId: batch.orgId,
      clientId: context.clientId,
      clientName: context.clientName,
      clientTrusted: context.clientTrusted,
      grantId: context.grantId,
      requestId: context.requestId,
      idempotencyKey: data.idempotencyKey,
      importBatchId: batch.id,
      replaceOperationId:
        existingOperation && ["CANCELLED", "EXPIRED", "FAILED"].includes(existingOperation.status)
          ? existingOperation.id
          : undefined
    });

    await tx.aiImportBatch.update({
      where: { id: batch.id },
      data: {
        status: "PREPARED",
        sheetName: sheet.name,
        mapping: jsonSafe(data.mapping),
        counts: jsonSafe(summary)
      }
    });
    await recordAudit(
      {
        actorId: actor.id,
        action: "ai.import.prepare",
        entityType: "AiImportBatch",
        entityId: batch.id,
        divisionId: batch.divisionId,
        source: context.source,
        requestId: context.requestId,
        context: {
          orgId: batch.orgId,
          pendingOperationId: operation.id,
          sheetName: sheet.name,
          mode,
          summary,
          previewHash: hash
        } as Prisma.InputJsonValue
      },
      tx
    );
    return operation;
  }, { timeout: 60000, maxWait: 10000 });

  return pending;
}

export async function importStatus(actor: Actor, batchId: string) {
  const batch = await loadBatch(actor, batchId);
  const [rows, pending] = await Promise.all([
    prisma.aiImportRow.findMany({ where: { batchId }, orderBy: [{ sheetName: "asc" }, { rowNumber: "asc" }] }),
    prisma.aiPendingOperation.findUnique({ where: { importBatchId: batchId } })
  ]);
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.status] = (counts[row.status] ?? 0) + 1;
  const audit = pending
    ? await prisma.auditEvent.findMany({
        where: {
          orgId: batch.orgId,
          OR: [{ entityType: "AiPendingOperation", entityId: pending.id }, { requestId: pending.requestId }]
        },
        orderBy: { createdAt: "asc" },
        include: { actor: { select: { id: true, name: true, role: true } } }
      })
    : [];
  return {
    batch: {
      id: batch.id,
      status: batch.status,
      originalFilename: batch.originalFilename,
      fileHash: batch.fileHash,
      fileSize: batch.fileSize,
      sheetName: batch.sheetName,
      counts: batch.counts,
      createdAt: batch.createdAt.toISOString(),
      committedAt: batch.committedAt?.toISOString() ?? null
    },
    rows: rows.map((row) => ({
      rowNumber: row.rowNumber,
      sheetName: row.sheetName,
      status: row.status,
      entityType: row.entityType,
      entityId: row.entityId,
      error: row.error,
      normalized: row.normalized,
      raw: row.raw
    })),
    counts,
    pendingOperation: pending ? describePendingOperation(pending) : null,
    audit
  };
}
