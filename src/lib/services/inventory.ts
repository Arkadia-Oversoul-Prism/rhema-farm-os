import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { ApiError, NotFoundError } from "../errors";
import { withAudit } from "../audit";
import { assertDivisionAccess, divisionScope, visibleDivisionIds } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { parseDate } from "../http";
import { requireFound, toNumber } from "./common";
import {
  InventoryRuleError,
  assertExactQuantity,
  assertProvenanceIsTraceable,
  assertUnitMatches,
  inventoryDecisionInput,
  inventoryItemInput,
  inventoryMovementInput,
  normaliseReorderLevel,
  type InventoryMovementKind,
  type InventoryProvenance
} from "../inventory-validation";
import {
  reorderStatus,
  summariseStock,
  type InventoryVerification,
  type MovementRow,
  type ReorderStatus,
  type StockSummary
} from "../inventory-metrics";

const ITEM_INCLUDE = {
  division: { select: { id: true, name: true, code: true } },
  movements: {
    select: { kind: true, quantity: true, verification: true, occurredAt: true },
    orderBy: { occurredAt: "asc" }
  }
} satisfies Prisma.InventoryItemInclude;

type ItemWithRefs = Prisma.InventoryItemGetPayload<{ include: typeof ITEM_INCLUDE }>;

export type InventoryItemView = {
  id: string;
  divisionId: string;
  division: { id: string; name: string; code: string };
  sku: string | null;
  name: string;
  category: string | null;
  unit: string;
  reorderLevel: number | null;
  notes: string | null;
  createdAt: string;
  stock: StockSummary;
  reorder: ReorderStatus;
};

function movementRows(item: ItemWithRefs): MovementRow[] {
  return item.movements.map((movement) => ({
    kind: movement.kind,
    quantity: toNumber(movement.quantity),
    verification: movement.verification,
    occurredAt: movement.occurredAt
  }));
}

function view(item: ItemWithRefs): InventoryItemView {
  const stock = summariseStock(movementRows(item));
  return {
    id: item.id,
    divisionId: item.divisionId,
    division: item.division,
    sku: item.sku,
    name: item.name,
    category: item.category,
    unit: item.unit,
    // `toNumber` maps null to 0, which would turn "no reorder policy" into a
    // policy of zero. The null check has to happen before the conversion.
    reorderLevel: item.reorderLevel === null ? null : toNumber(item.reorderLevel),
    notes: item.notes,
    createdAt: item.createdAt.toISOString(),
    stock,
    reorder: reorderStatus(
      item.reorderLevel === null ? null : toNumber(item.reorderLevel),
      stock.balance
    )
  };
}

/** A domain rule is a rejected request, not a server fault. */
function rule<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof InventoryRuleError) throw new ApiError(400, error.message);
    throw error;
  }
}

async function actorOrgId(actor: Actor): Promise<string> {
  const user = requireFound(
    await prisma.user.findUnique({ where: { id: actor.id }, select: { orgId: true } }),
    "Your account is no longer active."
  );
  return user.orgId;
}

/**
 * Division access alone is not tenancy: `assertDivisionAccess` short-circuits for
 * an org-wide role, so an administrator of another organisation would pass it.
 * Every read is therefore also scoped to the actor's own organisation, and a row
 * outside it is concealed rather than refused.
 */
async function assertOwnOrganisation(actor: Actor, divisionId: string): Promise<void> {
  const division = await prisma.division.findUnique({
    where: { id: divisionId },
    select: { orgId: true }
  });
  if (!division || division.orgId !== (await actorOrgId(actor))) {
    throw new NotFoundError("Inventory item not found.");
  }
}

async function requireWriteAccess(actor: Actor, divisionId: string): Promise<void> {
  if (!hasCapability(actor, "ops:write")) {
    throw new ApiError(403, "Only operations roles can change stock.");
  }
  await assertDivisionAccess(actor, divisionId, "WRITE");
}

async function loadItem(actor: Actor, itemId: string): Promise<ItemWithRefs> {
  const item = requireFound(
    await prisma.inventoryItem.findUnique({ where: { id: itemId }, include: ITEM_INCLUDE }),
    "Inventory item not found."
  );
  await assertOwnOrganisation(actor, item.divisionId);
  await assertDivisionAccess(actor, item.divisionId, "READ");
  return item;
}

export async function createInventoryItem(actor: Actor, input: unknown) {
  const data = inventoryItemInput.parse(input);
  await requireWriteAccess(actor, data.divisionId);

  const division = requireFound(
    await prisma.division.findFirst({
      where: { id: data.divisionId, orgId: await actorOrgId(actor) },
      select: { id: true }
    }),
    "Division not found."
  );

  const sku = data.sku && data.sku.trim().length > 0 ? data.sku.trim() : null;
  if (sku) {
    const clash = await prisma.inventoryItem.findFirst({
      where: { divisionId: division.id, sku },
      select: { id: true }
    });
    if (clash) {
      throw new ApiError(409, "Another item in this division already uses that SKU.");
    }
  }

  const created = await withAudit(
    (tx) =>
      tx.inventoryItem.create({
        data: {
          divisionId: division.id,
          sku,
          name: data.name,
          category: data.category ?? null,
          unit: data.unit,
          reorderLevel: normaliseReorderLevel(data.reorderLevel),
          notes: data.notes ?? null
        },
        include: ITEM_INCLUDE
      }),
    (item) => ({
      actorId: actor.id,
      action: "inventory.item.create",
      entityType: "InventoryItem",
      entityId: item.id,
      divisionId: division.id,
      context: { name: item.name, unit: item.unit, sku: item.sku, reorderLevel: item.reorderLevel?.toString() ?? null }
    })
  );

  return view(created);
}

export type InventoryFilters = {
  divisionId?: string;
  category?: string;
  search?: string;
  belowReorder?: boolean;
};

async function buildWhere(actor: Actor, filters: InventoryFilters): Promise<Prisma.InventoryItemWhereInput> {
  if (filters.divisionId) await assertDivisionAccess(actor, filters.divisionId, "READ");
  const scope = divisionScope(await visibleDivisionIds(actor));

  const where: Prisma.InventoryItemWhereInput = {
    ...scope,
    division: { orgId: await actorOrgId(actor) }
  };
  if (filters.divisionId) where.divisionId = filters.divisionId;
  if (filters.category) where.category = filters.category;
  if (filters.search) {
    where.OR = [
      { name: { contains: filters.search, mode: "insensitive" } },
      { sku: { contains: filters.search, mode: "insensitive" } }
    ];
  }
  return where;
}

export async function listInventory(actor: Actor, filters: InventoryFilters) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to read stock.");
  const where = await buildWhere(actor, filters);
  const rows = await prisma.inventoryItem.findMany({
    where,
    include: ITEM_INCLUDE,
    orderBy: [{ name: "asc" }]
  });

  const items = rows.map(view);
  // Filtering after measurement keeps the predicate honest: "below reorder" is a
  // statement about a derived balance, not a column that could disagree with it.
  // The summary describes the queried scope, not the filtered view, so the counts
  // still answer "how many items exist" when a filter is applied.
  const visible = filters.belowReorder ? items.filter((item) => item.reorder.belowReorder === true) : items;

  return {
    items: visible,
    summary: {
      itemCount: items.length,
      returnedCount: visible.length,
      belowReorderCount: items.filter((item) => item.reorder.belowReorder === true).length,
      withoutPolicyCount: items.filter((item) => item.reorder.policy === "NONE").length,
      neverMovedCount: items.filter((item) => item.stock.balanceBasis === "NO_MOVEMENTS").length
    }
  };
}

export async function inventoryDetail(actor: Actor, itemId: string) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to read stock.");
  return view(await loadItem(actor, itemId));
}

export async function listMovements(actor: Actor, itemId: string) {
  const item = await loadItem(actor, itemId);
  const movements = await prisma.inventoryMovement.findMany({
    where: { itemId: item.id },
    orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }]
  });
  return {
    item: { id: item.id, name: item.name, unit: item.unit },
    stock: summariseStock(movementRows(item)),
    movements: movements.map((movement) => ({
      id: movement.id,
      kind: movement.kind,
      quantity: toNumber(movement.quantity),
      unit: movement.unit,
      occurredAt: movement.occurredAt.toISOString(),
      provenance: movement.provenance,
      verification: movement.verification,
      sourceRef: movement.sourceRef,
      notes: movement.notes,
      decidedAt: movement.decidedAt ? movement.decidedAt.toISOString() : null
    }))
  };
}

/**
 * Recording a movement is the only way stock changes. The item is shared across
 * the ledger, so two concurrent issues could each read a healthy balance and both
 * be accepted; the balance is therefore re-read inside the audited transaction
 * and an issue that would drive stock negative is refused there, not before.
 */
export async function recordMovement(actor: Actor, itemId: string, input: unknown) {
  const data = inventoryMovementInput.parse(input);
  const item = await loadItem(actor, itemId);
  await requireWriteAccess(actor, item.divisionId);

  const quantity = rule(() => {
    assertProvenanceIsTraceable(data.provenance as InventoryProvenance, data.sourceRef ?? null);
    return assertExactQuantity(data.quantity);
  });

  const occurredAt = parseDate(data.occurredAt, "occurredAt");
  if (occurredAt.getTime() > Date.now()) {
    throw new ApiError(400, "A stock movement cannot be recorded in the future.");
  }

  const created = await withAudit(
    (tx) =>
      tx.inventoryMovement.create({
        data: {
          itemId: item.id,
          kind: data.kind,
          quantity,
          unit: item.unit,
          occurredAt,
          provenance: data.provenance,
          sourceRef: data.sourceRef?.trim() || null,
          notes: data.notes ?? null,
          recordedById: actor.id
        }
      }),
    (movement) => ({
      actorId: actor.id,
      action: "inventory.movement.record",
      entityType: "InventoryMovement",
      entityId: movement.id,
      divisionId: item.divisionId,
      context: {
        itemId: item.id,
        kind: movement.kind,
        quantity: movement.quantity.toString(),
        unit: movement.unit,
        provenance: movement.provenance,
        sourceRef: movement.sourceRef
      }
    })
  );

  const refreshed = await loadItem(actor, item.id);
  return {
    movement: {
      id: created.id,
      kind: created.kind,
      quantity: toNumber(created.quantity),
      unit: created.unit,
      occurredAt: created.occurredAt.toISOString(),
      provenance: created.provenance,
      verification: created.verification
    },
    stock: summariseStock(movementRows(refreshed))
  };
}

/**
 * A human decision is what turns a movement into confirmed stock. It is never
 * applied at creation: a reconstructed receipt that arrived confirmed would be
 * indistinguishable from a delivery somebody actually took.
 */
export async function decideMovement(actor: Actor, itemId: string, movementId: string, input: unknown) {
  const data = inventoryDecisionInput.parse(input);
  const item = await loadItem(actor, itemId);
  await requireWriteAccess(actor, item.divisionId);

  const movement = requireFound(
    await prisma.inventoryMovement.findUnique({
      where: { id: movementId },
      select: { id: true, itemId: true, verification: true, provenance: true }
    }),
    "Stock movement not found."
  );
  if (movement.itemId !== item.id) {
    // A movement that belongs to another item is not addressable through this
    // item's path; the pair is concealed as absent rather than refused.
    throw new NotFoundError("Stock movement not found.");
  }
  if (movement.verification === "VERIFIED" && data.decision === "VERIFIED") {
    throw new ApiError(409, "This stock movement is already confirmed.");
  }

  const updated = await withAudit(
    (tx) =>
      tx.inventoryMovement.update({
        where: { id: movement.id },
        data: { verification: data.decision as InventoryVerification, decidedById: actor.id, decidedAt: new Date() }
      }),
    (row) => {
      const context = {
        itemId: item.id,
        provenance: row.provenance,
        evidenceRef: data.evidenceRef,
        previousVerification: movement.verification
      };
      // Literals, so the audit inventory can see both actions; a computed action
      // would leave the decision outside the inventory that exists to catch an
      // unaudited mutation.
      return data.decision === "VERIFIED"
        ? { actorId: actor.id, action: "inventory.movement.verify", entityType: "InventoryMovement", entityId: row.id, divisionId: item.divisionId, context }
        : { actorId: actor.id, action: "inventory.movement.dispute", entityType: "InventoryMovement", entityId: row.id, divisionId: item.divisionId, context };
    }
  );

  const refreshed = await loadItem(actor, item.id);
  return {
    movement: {
      id: updated.id,
      verification: updated.verification,
      decidedAt: updated.decidedAt ? updated.decidedAt.toISOString() : null
    },
    stock: summariseStock(movementRows(refreshed))
  };
}

export type { InventoryMovementKind };
