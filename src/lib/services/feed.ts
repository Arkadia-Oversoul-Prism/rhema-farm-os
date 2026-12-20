import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { recordAudit, withAudit } from "../audit";
import { actorOrgId, assertDivisionAccess, divisionScope, hasOrgWideAccess, visibleDivisionIds } from "../access";
import { hasCapability, isReadOnly, type Actor } from "../permissions";
import { assertPositive, randomCode, requireFound, sumByKind, withSerializable } from "./common";
import { parseDate } from "../http";
import type { Prisma } from "@prisma/client";

async function ingredientBalance(
  tx: Prisma.TransactionClient,
  ingredientId: string,
  orgId: string,
  divisionId?: string
): Promise<number> {
  const rows = await tx.stockMovement.findMany({
    where: {
      orgId,
      ingredientId,
      ...(divisionId ? { OR: [{ divisionId }, { divisionId: null }] } : {})
    },
    select: { kind: true, quantity: true }
  });
  return sumByKind(rows, ["INGREDIENT_IN", "ADJUSTMENT"], ["INGREDIENT_OUT"]);
}

async function movementVisibility(actor: Actor): Promise<Prisma.StockMovementWhereInput> {
  const orgId = await actorOrgId(actor);
  if (hasOrgWideAccess(actor)) return { orgId };
  const ids = await visibleDivisionIds(actor);
  return {
    orgId,
    AND: [
      {
        OR: [
          { finishedGoodId: null },
          { finishedGood: { divisionId: { not: null } } }
        ]
      },
      {
        OR: [
          { divisionId: { in: ids ?? [] } },
          { divisionId: null, finishedGoodId: null },
          { divisionId: null, finishedGood: { divisionId: { in: ids ?? [] } } }
        ]
      }
    ]
  };
}

export type FinishedGoodBalanceScope = {
  orgId?: string;
  divisionId?: string;
  divisionIds?: string[];
};

export async function finishedGoodBalance(
  finishedGoodId: string,
  scope: FinishedGoodBalanceScope = {}
): Promise<number> {
  const rows = await prisma.stockMovement.findMany({
    where: {
      finishedGoodId,
      ...(scope.orgId ? { orgId: scope.orgId } : {}),
      ...(scope.divisionId ? { divisionId: scope.divisionId } : {}),
      ...(scope.divisionIds ? { OR: [{ divisionId: { in: scope.divisionIds } }, { divisionId: null }] } : {})
    },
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
  const orgId = await actorOrgId(actor);
  return withAudit(
    (tx) => tx.supplier.create({ data: { ...data, orgId } }),
    (supplier) => ({
      actorId: actor.id,
      action: "supplier.create",
      entityType: "Supplier",
      entityId: supplier.id,
      context: { name: supplier.name }
    })
  );
}

export async function listSuppliers(actor: Actor) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to view suppliers.");
  // Suppliers are organisation-wide master data, not division inventory.
  return prisma.supplier.findMany({ where: { orgId: await actorOrgId(actor) }, orderBy: { name: "asc" } });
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
  const orgId = await actorOrgId(actor);
  if (data.supplierId) {
    requireFound(await prisma.supplier.findFirst({ where: { id: data.supplierId, orgId } }), "Supplier not found.");
  }
  return withAudit(
    (tx) =>
      tx.ingredient.create({
        data: {
          orgId,
          name: data.name,
          unit: data.unit ?? "kg",
          reorderLevel: data.reorderLevel,
          supplierId: data.supplierId,
          notes: data.notes
        }
      }),
    (ingredient) => ({
      actorId: actor.id,
      action: "ingredient.create",
      entityType: "Ingredient",
      entityId: ingredient.id,
      context: { name: ingredient.name, unit: ingredient.unit }
    })
  );
}

export async function listIngredients(actor: Actor) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to view ingredients.");
  const visibility = await movementVisibility(actor);
  const orgId = await actorOrgId(actor);
  const ingredients = await prisma.ingredient.findMany({
    where: {
      orgId,
      ...(visibility ? { OR: [{ movements: { none: {} } }, { movements: { some: visibility } }] } : {})
    },
    orderBy: { name: "asc" },
    include: { supplier: true }
  });
  return Promise.all(
    ingredients.map(async (ingredient) => {
      const rows = await prisma.stockMovement.findMany({
        where: { ingredientId: ingredient.id, ...(visibility ?? {}) },
        select: { kind: true, quantity: true }
      });
      const supplierVisible = Boolean(ingredient.supplier && ingredient.supplier.orgId === orgId);
      return {
        ...ingredient,
        supplierId: supplierVisible ? ingredient.supplierId : null,
        supplier: supplierVisible ? ingredient.supplier : null,
        balance: sumByKind(rows, ["INGREDIENT_IN", "ADJUSTMENT"], ["INGREDIENT_OUT"])
      };
    })
  );
}

export const stockInput = z.object({
  ingredientId: z.string().min(1),
  divisionId: z.string().optional(),
  kind: z.enum(["INGREDIENT_IN", "ADJUSTMENT"]),
  quantity: z.coerce.number().refine((value) => value !== 0, "Quantity must not be zero."),
  unit: z.string().trim().max(20).optional(),
  occurredAt: z.string().optional(),
  notes: z.string().trim().max(500).optional()
});

export async function recordIngredientStock(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to change ingredient stock.");
  const data = stockInput.parse(input);
  const orgId = await actorOrgId(actor);
  const ingredient = requireFound(
    await prisma.ingredient.findFirst({ where: { id: data.ingredientId, orgId } }),
    "Ingredient not found."
  );
  if (data.divisionId) await assertDivisionAccess(actor, data.divisionId, "WRITE");
  if (data.kind === "ADJUSTMENT" && !data.notes) {
    throw new ApiError(400, "Explain the reason for a stock adjustment.");
  }

  return withSerializable(async (tx) => {
    if (data.kind === "ADJUSTMENT" && data.quantity < 0) {
      const balance = await ingredientBalance(tx, ingredient.id, orgId, data.divisionId);
      if (balance + data.quantity < 0) throw new ApiError(400, "The adjustment would make stock negative.");
    }
    const movement = await tx.stockMovement.create({
      data: {
        orgId,
        kind: data.kind,
        ingredientId: ingredient.id,
        divisionId: data.divisionId,
        quantity: data.quantity,
        unit: data.unit ?? ingredient.unit,
        occurredAt: data.occurredAt ? parseDate(data.occurredAt, "occurredAt") : new Date(),
        notes: data.notes,
        recordedById: actor.id
      }
    });
    await recordAudit(
      {
        actorId: actor.id,
        action: "ingredient.stock.record",
        entityType: "StockMovement",
        entityId: movement.id,
        divisionId: movement.divisionId,
        context: { ingredientId: ingredient.id, kind: movement.kind, quantity: data.quantity }
      },
      tx
    );
    return movement;
  });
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
  if (isReadOnly(actor)) throw new ApiError(403, "The EXECUTIVE role is read-only.");
  if (!hasCapability(actor, "recipe:write")) throw new ApiError(403, "Recipe access is restricted.");
  const data = recipeInput.parse(input);
  const orgId = await actorOrgId(actor);
  const existing = await prisma.recipe.findFirst({
    where: { orgId, name: data.name },
    orderBy: { version: "desc" }
  });
  const ingredientIds = data.items.map((item) => item.ingredientId);
  const found = await prisma.ingredient.count({ where: { id: { in: ingredientIds }, orgId } });
  if (found !== new Set(ingredientIds).size) throw new ApiError(400, "One or more ingredients do not exist.");

  return withAudit(
    (tx) =>
      tx.recipe.create({
        data: {
          orgId,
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
      }),
    (recipe) => ({
      actorId: actor.id,
      action: "recipe.create",
      entityType: "Recipe",
      entityId: recipe.id,
      context: { name: recipe.name, version: recipe.version }
    })
  );
}

export async function listRecipes(actor: Actor) {
  if (!hasCapability(actor, "recipe:read")) throw new ApiError(403, "Recipe access is restricted.");
  const orgId = await actorOrgId(actor);
  const recipes = await prisma.recipe.findMany({
    where: { orgId },
    orderBy: [{ name: "asc" }, { version: "desc" }],
    include: { items: { include: { ingredient: { select: { id: true, name: true, unit: true, orgId: true } } } } }
  });
  return recipes.filter((recipe) => recipe.items.every((item) => item.ingredient.orgId === orgId));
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
  const orgId = await actorOrgId(actor);
  await assertDivisionAccess(actor, data.divisionId, "WRITE");

  let lines = data.items ?? [];
  if (data.recipeId) {
    if (!hasCapability(actor, "recipe:read")) {
      throw new ApiError(403, "Recipe access is restricted.");
    }
    const recipe = requireFound(
      await prisma.recipe.findFirst({ where: { id: data.recipeId, orgId }, include: { items: true } }),
      "Recipe not found."
    );
    lines = recipe.items.map((item) => ({ ingredientId: item.ingredientId, quantity: item.quantity.toNumber(), unit: item.unit }));
  }
  if (lines.length === 0) throw new ApiError(400, "Record the ingredients consumed by this batch.");

  return withSerializable(async (tx) => {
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
      const ingredient = requireFound(
        await tx.ingredient.findFirst({ where: { id: line.ingredientId, orgId } }),
        "Ingredient not found."
      );
      const balance = await ingredientBalance(tx, ingredient.id, orgId, data.divisionId);
      if (balance < line.quantity) {
        throw new ApiError(400, `Not enough ${ingredient.name} in stock (${balance} ${ingredient.unit} available).`);
      }
      await tx.batchIngredient.create({
        data: { batchId: created.id, ingredientId: ingredient.id, quantity: line.quantity, unit: line.unit ?? ingredient.unit }
      });
      await tx.stockMovement.create({
        data: {
          orgId,
          kind: "INGREDIENT_OUT",
          ingredientId: ingredient.id,
          divisionId: data.divisionId,
          quantity: line.quantity,
          unit: line.unit ?? ingredient.unit,
          refType: "ProductionBatch",
          refId: created.id,
          recordedById: actor.id
        }
      });
    }

    await recordAudit(
      {
        actorId: actor.id,
        action: "batch.create",
        entityType: "ProductionBatch",
        entityId: created.id,
        divisionId: created.divisionId,
        context: { batchCode: created.batchCode, lines: lines.length }
      },
      tx
    );
    return created;
  });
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
    const orgId = batch.division.orgId;
    let finishedGood = await tx.finishedGood.findFirst({
      where: { orgId, divisionId: batch.divisionId, name: `Feed — ${batch.division.name}` }
    });
    if (!finishedGood) {
      finishedGood = await tx.finishedGood.create({
        data: { orgId, name: `Feed — ${batch.division.name}`, unit: "kg", divisionId: batch.divisionId }
      });
    }
    await tx.stockMovement.create({
      data: {
        orgId,
        kind: "FINISHED_IN",
        finishedGoodId: finishedGood.id,
        divisionId: batch.divisionId,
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
    await recordAudit(
      {
        actorId: actor.id,
        action: "batch.complete",
        entityType: "ProductionBatch",
        entityId: batch.id,
        divisionId: batch.divisionId,
        context: { outputKg: data.outputKg, bagCount: data.bagCount ?? null }
      },
      tx
    );
    return { batch: updated, finishedGood };
  });

  return result.batch;
}

export async function listBatches(actor: Actor, divisionId?: string) {
  if (divisionId) await assertDivisionAccess(actor, divisionId, "READ");
  const ids = await visibleDivisionIds(actor);
  const orgId = await actorOrgId(actor);
  const canSeeRecipe = hasCapability(actor, "recipe:read");
  const batches = await prisma.productionBatch.findMany({
    where: divisionId ? { divisionId } : divisionScope(ids),
    orderBy: { plannedAt: "desc" },
    take: 100,
    include: {
      division: { select: { id: true, name: true } },
      items: { include: { ingredient: { select: { id: true, name: true, unit: true, orgId: true } } } },
      recipe: canSeeRecipe ? { select: { id: true, name: true, version: true, orgId: true } } : false
    }
  });
  return batches.filter(
    (batch) =>
      (!batch.recipe || batch.recipe.orgId === orgId) &&
      batch.items.every((item) => item.ingredient.orgId === orgId)
  );
}

export async function listFinishedGoods(actor: Actor) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to view finished stock.");
  const orgId = await actorOrgId(actor);
  const ids = await visibleDivisionIds(actor);
  const visible = ids === null ? null : new Set(ids);
  const scope: FinishedGoodBalanceScope = hasOrgWideAccess(actor)
    ? { orgId }
    : { orgId, divisionIds: ids ?? [] };
  const goods = await prisma.finishedGood.findMany({
    where: hasOrgWideAccess(actor) ? { orgId } : { orgId, divisionId: { in: ids ?? [] } },
    orderBy: { name: "asc" },
    include: { product: true }
  });
  return Promise.all(
    goods.map(async (good) => {
      const productVisible = Boolean(
        good.product &&
          good.product.orgId === orgId &&
          (!good.product.divisionId || visible === null || visible.has(good.product.divisionId))
      );
      return {
        ...good,
        productId: productVisible ? good.productId : null,
        product: productVisible ? good.product : null,
        balance: await finishedGoodBalance(good.id, scope)
      };
    })
  );
}

export async function listStockMovements(actor: Actor, filter: { ingredientId?: string; finishedGoodId?: string } = {}) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to view stock movements.");
  const orgId = await actorOrgId(actor);
  if (filter.finishedGoodId) {
    const good = requireFound(
      await prisma.finishedGood.findFirst({
        where: { id: filter.finishedGoodId, orgId },
        select: { divisionId: true }
      }),
      "Finished stock not found."
    );
    if (good.divisionId) await assertDivisionAccess(actor, good.divisionId, "READ");
  }
  if (filter.ingredientId) {
    requireFound(await prisma.ingredient.findFirst({ where: { id: filter.ingredientId, orgId } }), "Ingredient not found.");
  }
  const visibility = await movementVisibility(actor);
  const ids = await visibleDivisionIds(actor);
  const visible = ids === null ? null : new Set(ids);
  const movements = await prisma.stockMovement.findMany({
    where: {
      ...visibility,
      ...(filter.ingredientId ? { ingredientId: filter.ingredientId } : {}),
      ...(filter.finishedGoodId ? { finishedGoodId: filter.finishedGoodId } : {})
    },
    orderBy: { occurredAt: "desc" },
    take: 200,
    include: {
      ingredient: { select: { id: true, name: true, unit: true, orgId: true } },
      finishedGood: { select: { id: true, name: true, unit: true, orgId: true, divisionId: true } }
    }
  });
  return movements.map((movement) => {
    const ingredientVisible = Boolean(movement.ingredient && movement.ingredient.orgId === orgId);
    const finishedGoodVisible = Boolean(
      movement.finishedGood &&
        movement.finishedGood.orgId === orgId &&
        (movement.finishedGood.divisionId === null
          ? hasOrgWideAccess(actor)
          : visible === null || visible.has(movement.finishedGood.divisionId))
    );
    return {
      ...movement,
      ingredientId: ingredientVisible ? movement.ingredientId : null,
      ingredient: ingredientVisible && movement.ingredient
        ? { id: movement.ingredient.id, name: movement.ingredient.name, unit: movement.ingredient.unit }
        : null,
      finishedGoodId: finishedGoodVisible ? movement.finishedGoodId : null,
      finishedGood: finishedGoodVisible && movement.finishedGood
        ? { id: movement.finishedGood.id, name: movement.finishedGood.name, unit: movement.finishedGood.unit }
        : null
    };
  });
}
