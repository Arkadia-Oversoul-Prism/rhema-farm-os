import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { recordAudit } from "../audit";
import { assertDivisionAccess, divisionScope, visibleDivisionIds } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { assertPositive, randomCode, requireFound, sumByKind, withSerializable } from "./common";
import { parseDate } from "../http";
import type { Prisma } from "@prisma/client";

async function ingredientBalance(tx: Prisma.TransactionClient, ingredientId: string): Promise<number> {
  const rows = await tx.stockMovement.findMany({ where: { ingredientId }, select: { kind: true, quantity: true } });
  return sumByKind(rows, ["INGREDIENT_IN", "ADJUSTMENT"], ["INGREDIENT_OUT"]);
}

export async function finishedGoodBalance(finishedGoodId: string): Promise<number> {
  const rows = await prisma.stockMovement.findMany({
    where: { finishedGoodId },
    select: { kind: true, quantity: true }
  });
  return sumByKind(rows, ["FINISHED_IN", "ADJUSTMENT"], ["FINISHED_OUT"]);
}

export const supplierInput = z.object({
  name: z.string().trim().min(1).max(120),
  contactName: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().email().max(160).optional(),
  notes: z.string().trim().max(500).optional()
});

export async function createSupplier(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record suppliers.");
  const data = supplierInput.parse(input);
  const supplier = await prisma.supplier.create({ data });
  await recordAudit({ actorId: actor.id, action: "supplier.create", entityType: "Supplier", entityId: supplier.id, context: { name: supplier.name } });
  return supplier;
}

export async function listSuppliers(actor: Actor) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to view suppliers.");
  return prisma.supplier.findMany({ orderBy: { name: "asc" } });
}

export const ingredientInput = z.object({
  name: z.string().trim().min(1).max(80),
  unit: z.string().trim().min(1).max(20).optional(),
  reorderLevel: z.coerce.number().nonnegative().optional(),
  supplierId: z.string().optional(),
  notes: z.string().trim().max(500).optional()
});

export async function createIngredient(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record ingredients.");
  const data = ingredientInput.parse(input);
  if (data.supplierId) requireFound(await prisma.supplier.findUnique({ where: { id: data.supplierId } }), "Supplier not found.");
  const ingredient = await prisma.ingredient.create({
    data: {
      name: data.name,
      unit: data.unit ?? "kg",
      reorderLevel: data.reorderLevel,
      supplierId: data.supplierId,
      notes: data.notes
    }
  });
  await recordAudit({
    actorId: actor.id,
    action: "ingredient.create",
    entityType: "Ingredient",
    entityId: ingredient.id,
    context: { name: ingredient.name, unit: ingredient.unit }
  });
  return ingredient;
}

export async function listIngredients(actor: Actor) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to view ingredients.");
  const ingredients = await prisma.ingredient.findMany({ orderBy: { name: "asc" }, include: { supplier: true } });
  const balances = await Promise.all(
    ingredients.map(async (ingredient) => {
      const rows = await prisma.stockMovement.findMany({
        where: { ingredientId: ingredient.id },
        select: { kind: true, quantity: true }
      });
      return { ...ingredient, balance: sumByKind(rows, ["INGREDIENT_IN", "ADJUSTMENT"], ["INGREDIENT_OUT"]) };
    })
  );
  return balances;
}

export const stockInput = z.object({
  ingredientId: z.string().min(1),
  kind: z.enum(["INGREDIENT_IN", "ADJUSTMENT"]),
  quantity: z.coerce.number().refine((value) => value !== 0, "Quantity must not be zero."),
  unit: z.string().trim().max(20).optional(),
  occurredAt: z.string().optional(),
  notes: z.string().trim().max(500).optional()
});

export async function recordIngredientStock(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to change ingredient stock.");
  const data = stockInput.parse(input);
  const ingredient = requireFound(await prisma.ingredient.findUnique({ where: { id: data.ingredientId } }), "Ingredient not found.");
  if (data.kind === "ADJUSTMENT" && !data.notes) {
    throw new ApiError(400, "Explain the reason for a stock adjustment.");
  }

  const movement = await withSerializable(async (tx) => {
    if (data.kind === "ADJUSTMENT" && data.quantity < 0) {
      const balance = await ingredientBalance(tx, ingredient.id);
      if (balance + data.quantity < 0) throw new ApiError(400, "The adjustment would make stock negative.");
    }
    return tx.stockMovement.create({
      data: {
        kind: data.kind,
        ingredientId: ingredient.id,
        quantity: data.quantity,
        unit: data.unit ?? ingredient.unit,
        occurredAt: data.occurredAt ? parseDate(data.occurredAt, "occurredAt") : new Date(),
        notes: data.notes,
        recordedById: actor.id
      }
    });
  });

  await recordAudit({
    actorId: actor.id,
    action: "ingredient.stock.record",
    entityType: "StockMovement",
    entityId: movement.id,
    context: { ingredientId: ingredient.id, kind: movement.kind, quantity: data.quantity }
  });
  return movement;
}

export const recipeInput = z.object({
  name: z.string().trim().min(1).max(120),
  species: z.string().trim().max(60).optional(),
  notes: z.string().trim().max(1000).optional(),
  items: z
    .array(
      z.object({
        ingredientId: z.string().min(1),
        quantity: z.coerce.number().positive(),
        unit: z.string().trim().max(20).optional()
      })
    )
    .min(1)
});

export async function createRecipe(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "recipe:write")) throw new ApiError(403, "Recipe access is restricted.");
  const data = recipeInput.parse(input);
  const existing = await prisma.recipe.findFirst({ where: { name: data.name }, orderBy: { version: "desc" } });
  const ingredientIds = data.items.map((item) => item.ingredientId);
  const found = await prisma.ingredient.count({ where: { id: { in: ingredientIds } } });
  if (found !== new Set(ingredientIds).size) throw new ApiError(400, "One or more ingredients do not exist.");

  const recipe = await prisma.recipe.create({
    data: {
      name: data.name,
      version: (existing?.version ?? 0) + 1,
      species: data.species,
      notes: data.notes,
      createdById: actor.id,
      items: {
        create: data.items.map((item) => ({
          ingredientId: item.ingredientId,
          quantity: item.quantity,
          unit: item.unit ?? "kg"
        }))
      }
    },
    include: { items: true }
  });
  await recordAudit({
    actorId: actor.id,
    action: "recipe.create",
    entityType: "Recipe",
    entityId: recipe.id,
    context: { name: recipe.name, version: recipe.version }
  });
  return recipe;
}

export async function listRecipes(actor: Actor) {
  if (!hasCapability(actor, "recipe:read")) throw new ApiError(403, "Recipe access is restricted.");
  return prisma.recipe.findMany({
    orderBy: [{ name: "asc" }, { version: "desc" }],
    include: { items: { include: { ingredient: { select: { id: true, name: true, unit: true } } } } }
  });
}

export const batchInput = z.object({
  divisionId: z.string().min(1),
  recipeId: z.string().optional(),
  plannedAt: z.string().optional(),
  notes: z.string().trim().max(1000).optional(),
  items: z
    .array(
      z.object({
        ingredientId: z.string().min(1),
        quantity: z.coerce.number().positive(),
        unit: z.string().trim().max(20).optional()
      })
    )
    .optional()
});

export async function createBatch(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record production batches.");
  const data = batchInput.parse(input);
  await assertDivisionAccess(actor, data.divisionId, "WRITE");

  let lines = data.items ?? [];
  if (data.recipeId) {
    if (!hasCapability(actor, "recipe:read")) {
      throw new ApiError(403, "Recipe access is restricted.");
    }
    const recipe = requireFound(await prisma.recipe.findUnique({ where: { id: data.recipeId }, include: { items: true } }), "Recipe not found.");
    lines = recipe.items.map((item) => ({ ingredientId: item.ingredientId, quantity: item.quantity.toNumber(), unit: item.unit }));
  }
  if (lines.length === 0) throw new ApiError(400, "Record the ingredients consumed by this batch.");

  const batch = await withSerializable(async (tx) => {
    const created = await tx.productionBatch.create({
      data: {
        divisionId: data.divisionId,
        recipeId: data.recipeId,
        batchCode: randomCode("BATCH"),
        plannedAt: data.plannedAt ? parseDate(data.plannedAt, "plannedAt") : new Date(),
        status: "IN_PROGRESS",
        responsibleUserId: actor.id,
        notes: data.notes
      }
    });

    for (const line of lines) {
      const ingredient = requireFound(await tx.ingredient.findUnique({ where: { id: line.ingredientId } }), "Ingredient not found.");
      const balance = await ingredientBalance(tx, ingredient.id);
      if (balance < line.quantity) {
        throw new ApiError(400, `Not enough ${ingredient.name} in stock (${balance} ${ingredient.unit} available).`);
      }
      await tx.batchIngredient.create({
        data: { batchId: created.id, ingredientId: ingredient.id, quantity: line.quantity, unit: line.unit ?? ingredient.unit }
      });
      await tx.stockMovement.create({
        data: {
          kind: "INGREDIENT_OUT",
          ingredientId: ingredient.id,
          quantity: line.quantity,
          unit: line.unit ?? ingredient.unit,
          refType: "ProductionBatch",
          refId: created.id,
          recordedById: actor.id
        }
      });
    }
    return created;
  });

  await recordAudit({
    actorId: actor.id,
    action: "batch.create",
    entityType: "ProductionBatch",
    entityId: batch.id,
    divisionId: batch.divisionId,
    context: { batchCode: batch.batchCode, lines: lines.length }
  });
  return batch;
}

export const batchCompleteInput = z.object({
  outputKg: z.coerce.number().positive(),
  bagCount: z.coerce.number().int().positive().optional(),
  bagWeightKg: z.coerce.number().positive().optional(),
  qualityResult: z.enum(["PASS", "CONDITIONAL", "FAIL"]).optional(),
  qualityNotes: z.string().trim().max(1000).optional(),
  producedAt: z.string().optional()
});

export async function completeBatch(actor: Actor, batchId: string, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to complete batches.");
  const data = batchCompleteInput.parse(input);
  const batch = requireFound(
    await prisma.productionBatch.findUnique({ where: { id: batchId }, include: { division: true } }),
    "Batch not found."
  );
  await assertDivisionAccess(actor, batch.divisionId, "WRITE");
  if (batch.status !== "IN_PROGRESS") throw new ApiError(409, "Only a batch in progress can be completed.");
  assertPositive(data.outputKg, "Output");

  const result = await withSerializable(async (tx) => {
    let finishedGood = await tx.finishedGood.findFirst({ where: { divisionId: batch.divisionId, name: `Feed — ${batch.division.name}` } });
    if (!finishedGood) {
      finishedGood = await tx.finishedGood.create({
        data: { name: `Feed — ${batch.division.name}`, unit: "kg", divisionId: batch.divisionId }
      });
    }
    await tx.stockMovement.create({
      data: {
        kind: "FINISHED_IN",
        finishedGoodId: finishedGood.id,
        quantity: data.outputKg,
        unit: "kg",
        refType: "ProductionBatch",
        refId: batch.id,
        recordedById: actor.id
      }
    });
    const updated = await tx.productionBatch.update({
      where: { id: batch.id },
      data: {
        status: "COMPLETED",
        producedAt: data.producedAt ? parseDate(data.producedAt, "producedAt") : new Date(),
        outputKg: data.outputKg,
        bagCount: data.bagCount,
        bagWeightKg: data.bagWeightKg,
        qualityResult: data.qualityResult,
        qualityNotes: data.qualityNotes
      }
    });
    if (data.qualityResult) {
      await tx.qualityRecord.create({
        data: {
          batchId: batch.id,
          inspectedAt: new Date(),
          result: data.qualityResult,
          notes: data.qualityNotes,
          inspectedById: actor.id
        }
      });
    }
    return { batch: updated, finishedGood };
  });

  await recordAudit({
    actorId: actor.id,
    action: "batch.complete",
    entityType: "ProductionBatch",
    entityId: batch.id,
    divisionId: batch.divisionId,
    context: { outputKg: data.outputKg, bagCount: data.bagCount ?? null }
  });
  return result.batch;
}

export async function listBatches(actor: Actor, divisionId?: string) {
  if (divisionId) await assertDivisionAccess(actor, divisionId, "READ");
  const ids = await visibleDivisionIds(actor);
  const canSeeRecipe = hasCapability(actor, "recipe:read");
  return prisma.productionBatch.findMany({
    where: divisionId ? { divisionId } : divisionScope(ids),
    orderBy: { plannedAt: "desc" },
    take: 100,
    include: {
      division: { select: { id: true, name: true } },
      items: { include: { ingredient: { select: { id: true, name: true, unit: true } } } },
      recipe: canSeeRecipe ? { select: { id: true, name: true, version: true } } : false
    }
  });
}

export async function listFinishedGoods(actor: Actor) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to view finished stock.");
  const goods = await prisma.finishedGood.findMany({ orderBy: { name: "asc" }, include: { product: true } });
  return Promise.all(
    goods.map(async (good) => ({
      ...good,
      balance: await finishedGoodBalance(good.id)
    }))
  );
}

export async function listStockMovements(actor: Actor, filter: { ingredientId?: string; finishedGoodId?: string } = {}) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to view stock movements.");
  return prisma.stockMovement.findMany({
    where: {
      ...(filter.ingredientId ? { ingredientId: filter.ingredientId } : {}),
      ...(filter.finishedGoodId ? { finishedGoodId: filter.finishedGoodId } : {})
    },
    orderBy: { occurredAt: "desc" },
    take: 200,
    include: {
      ingredient: { select: { id: true, name: true, unit: true } },
      finishedGood: { select: { id: true, name: true, unit: true } }
    }
  });
}
