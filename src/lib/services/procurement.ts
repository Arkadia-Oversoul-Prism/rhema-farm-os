import type { Prisma } from "@prisma/client";
import { prisma } from "../db";
import { ApiError, NotFoundError } from "../errors";
import { recordAudit, withAudit } from "../audit";
import { assertDivisionAccess, divisionScope, visibleDivisionIds } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { parseDate } from "../http";
import { requireFound, toNumber, withSerializable } from "./common";
import { INCREASING_KINDS, assertUnitMatches, InventoryRuleError } from "../inventory-validation";
import { lineProgress, orderProgress, statusAfterReceipt, type OrderProgress } from "../procurement-metrics";
import {
  ProcurementRuleError,
  RECEIVABLE_STATUSES,
  abortInput,
  assertDecisionReason,
  assertExactOrderedQuantity,
  assertExactUnitPrice,
  assertLineIsReceivable,
  assertReceiptWithinOrder,
  assertSeparateDecider,
  assertTransition,
  engagementDecisionInput,
  engagementInput,
  normaliseOrderedQuantity,
  normaliseUnitPrice,
  orderDecisionInput,
  purchaseOrderInput,
  receiptInput,
  type OrderDecision
} from "../procurement-validation";

const ORDER_INCLUDE = {
  division: { select: { id: true, name: true, code: true } },
  engagement: { select: { id: true, supplier: { select: { id: true, name: true } } } },
  lines: {
    orderBy: { id: "asc" },
    include: {
      inventoryItem: { select: { id: true, name: true, unit: true } },
      movements: { select: { kind: true, quantity: true } }
    }
  }
} satisfies Prisma.PurchaseOrderInclude;

type OrderWithRefs = Prisma.PurchaseOrderGetPayload<{ include: typeof ORDER_INCLUDE }>;
type OrderLineWithRefs = OrderWithRefs["lines"][number];

const ENGAGEMENT_INCLUDE = {
  division: { select: { id: true, name: true, code: true } },
  supplier: { select: { id: true, name: true, contactName: true, phone: true, email: true } },
  purchaseOrders: { select: { status: true } }
} satisfies Prisma.SupplierEngagementInclude;

type EngagementWithRefs = Prisma.SupplierEngagementGetPayload<{ include: typeof ENGAGEMENT_INCLUDE }>;

const TERMINAL_STATUSES = ["COMPLETED", "REJECTED", "ABORTED"] as const;

export type PurchaseOrderLineView = {
  id: string;
  description: string;
  unit: string;
  unitPrice: number;
  lineValue: number;
  notes: string | null;
  inventoryItemId: string | null;
  inventoryItem: { id: string; name: string; unit: string } | null;
  orderedQuantity: number;
  receivedQuantity: number;
  remainingQuantity: number;
  fullyReceived: boolean;
};

export type PurchaseOrderView = {
  id: string;
  divisionId: string;
  division: { id: string; name: string; code: string };
  engagementId: string;
  supplier: { id: string; name: string };
  reference: string;
  status: string;
  currency: string;
  expectedAt: string | null;
  notes: string | null;
  requestedById: string | null;
  submittedAt: string | null;
  decidedById: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  createdAt: string;
  progress: OrderProgress;
  lines: PurchaseOrderLineView[];
};

export type SupplierEngagementView = {
  id: string;
  divisionId: string;
  division: { id: string; name: string; code: string };
  supplier: { id: string; name: string; contactName: string | null; phone: string | null; email: string | null };
  accountRef: string | null;
  paymentTermsDays: number | null;
  isActive: boolean;
  suspendedAt: string | null;
  suspendedReason: string | null;
  notes: string | null;
  createdAt: string;
  openOrderCount: number;
};

/** A domain rule is a rejected request, not a server fault. */
function rule<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof ProcurementRuleError) throw new ApiError(400, error.message);
    // The unit rule is shared with the inventory domain; a unit mismatch is the same
    // class of rejection whether it is caught when ordering or when receiving.
    if (error instanceof InventoryRuleError) throw new ApiError(400, error.message);
    throw error;
  }
}

function receivedOnLine(line: OrderLineWithRefs): number {
  return line.movements
    .filter((movement) => (INCREASING_KINDS as readonly string[]).includes(movement.kind))
    .reduce((total, movement) => total + toNumber(movement.quantity), 0);
}

function lineView(line: OrderLineWithRefs): PurchaseOrderLineView {
  const orderedQuantity = toNumber(line.quantity);
  const unitPrice = toNumber(line.unitPrice);
  const progress = lineProgress(orderedQuantity, receivedOnLine(line));
  return {
    id: line.id,
    description: line.description,
    unit: line.unit,
    unitPrice,
    lineValue: Math.round(orderedQuantity * unitPrice * 100) / 100,
    notes: line.notes,
    inventoryItemId: line.inventoryItemId,
    inventoryItem: line.inventoryItem,
    orderedQuantity,
    receivedQuantity: progress.receivedQuantity,
    remainingQuantity: progress.remainingQuantity,
    fullyReceived: progress.fullyReceived
  };
}

function orderView(order: OrderWithRefs): PurchaseOrderView {
  const lines = order.lines.map(lineView);
  return {
    id: order.id,
    divisionId: order.divisionId,
    division: order.division,
    engagementId: order.engagementId,
    supplier: order.engagement.supplier,
    reference: order.reference,
    status: order.status,
    currency: order.currency,
    expectedAt: order.expectedAt ? order.expectedAt.toISOString() : null,
    notes: order.notes,
    requestedById: order.requestedById,
    submittedAt: order.submittedAt ? order.submittedAt.toISOString() : null,
    decidedById: order.decidedById,
    decidedAt: order.decidedAt ? order.decidedAt.toISOString() : null,
    decisionReason: order.decisionReason,
    createdAt: order.createdAt.toISOString(),
    progress: orderProgress(
      lines.map((line) => ({
        orderedQuantity: line.orderedQuantity,
        receivedQuantity: line.receivedQuantity,
        unitPrice: line.unitPrice
      }))
    ),
    lines
  };
}

function engagementView(engagement: EngagementWithRefs): SupplierEngagementView {
  return {
    id: engagement.id,
    divisionId: engagement.divisionId,
    division: engagement.division,
    supplier: engagement.supplier,
    accountRef: engagement.accountRef,
    paymentTermsDays: engagement.paymentTermsDays,
    isActive: engagement.isActive,
    suspendedAt: engagement.suspendedAt ? engagement.suspendedAt.toISOString() : null,
    suspendedReason: engagement.suspendedReason,
    notes: engagement.notes,
    createdAt: engagement.createdAt.toISOString(),
    openOrderCount: engagement.purchaseOrders.filter(
      (order) => !(TERMINAL_STATUSES as readonly string[]).includes(order.status)
    ).length
  };
}

async function actorOrg(actor: Actor): Promise<{ id: string; currency: string }> {
  return requireFound(
    await prisma.user.findUnique({
      where: { id: actor.id },
      select: { org: { select: { id: true, currency: true } } }
    }),
    "Your account is no longer active."
  ).org;
}

/**
 * Division access is not tenancy on its own: `assertDivisionAccess` short-circuits for an
 * org-wide role, so an administrator of another organisation would pass it. Every read is
 * therefore also scoped to the actor's own organisation, and a row outside it is
 * concealed as absent rather than refused.
 */
async function assertDivisionInActorOrg(actor: Actor, divisionId: string): Promise<void> {
  const org = await actorOrg(actor);
  const division = await prisma.division.findUnique({
    where: { id: divisionId },
    select: { orgId: true }
  });
  if (!division || division.orgId !== org.id) {
    throw new NotFoundError("Division not found.");
  }
}

async function requireWriteAccess(actor: Actor, divisionId: string): Promise<void> {
  if (!hasCapability(actor, "ops:write")) {
    throw new ApiError(403, "Only operations roles can commit the farm to a purchase.");
  }
  await assertDivisionAccess(actor, divisionId, "WRITE");
}

async function requireReadAccess(actor: Actor, divisionId: string): Promise<void> {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to read procurement records.");
  await assertDivisionAccess(actor, divisionId, "READ");
}

export async function createEngagement(actor: Actor, input: unknown): Promise<SupplierEngagementView> {
  const data = engagementInput.parse(input);
  await requireWriteAccess(actor, data.divisionId);
  await assertDivisionInActorOrg(actor, data.divisionId);

  const supplier = requireFound(
    await prisma.supplier.findUnique({ where: { id: data.supplierId }, select: { id: true, name: true } }),
    "Supplier not found."
  );

  const existing = await prisma.supplierEngagement.findFirst({
    where: { divisionId: data.divisionId, supplierId: supplier.id },
    select: { id: true }
  });
  if (existing) {
    throw new ApiError(409, "This division already trades with that supplier.");
  }

  const created = await withAudit(
    (tx) =>
      tx.supplierEngagement.create({
        data: {
          divisionId: data.divisionId,
          supplierId: supplier.id,
          accountRef: data.accountRef?.trim() || null,
          paymentTermsDays: data.paymentTermsDays ?? null,
          notes: data.notes?.trim() || null
        },
        include: ENGAGEMENT_INCLUDE
      }),
    (engagement) => ({
      actorId: actor.id,
      action: "procurement.engagement.create",
      entityType: "SupplierEngagement",
      entityId: engagement.id,
      divisionId: engagement.divisionId,
      context: { supplierId: engagement.supplierId, accountRef: engagement.accountRef }
    })
  );

  return engagementView(created);
}

export type EngagementFilters = { divisionId?: string; activeOnly?: boolean };

export async function listEngagements(actor: Actor, filters: EngagementFilters) {
  if (filters.divisionId) await requireReadAccess(actor, filters.divisionId);
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to read procurement records.");
  const org = await actorOrg(actor);

  const where: Prisma.SupplierEngagementWhereInput = {
    ...divisionScope(await visibleDivisionIds(actor)),
    division: { orgId: org.id }
  };
  if (filters.divisionId) where.divisionId = filters.divisionId;
  if (filters.activeOnly) where.isActive = true;

  const rows = await prisma.supplierEngagement.findMany({
    where,
    include: ENGAGEMENT_INCLUDE,
    orderBy: [{ createdAt: "desc" }]
  });
  const engagements = rows.map(engagementView);
  return {
    engagements,
    summary: {
      engagementCount: engagements.length,
      activeCount: engagements.filter((engagement) => engagement.isActive).length,
      suspendedCount: engagements.filter((engagement) => !engagement.isActive).length
    }
  };
}

/**
 * Suspending an engagement stops new orders without deleting anything: the orders that
 * already exist keep their history and stay readable. Restoring is the same decision in
 * the other direction, and both are recorded as literals so the audit inventory sees them.
 */
export async function decideEngagement(actor: Actor, engagementId: string, input: unknown) {
  const data = engagementDecisionInput.parse(input);
  const engagement = requireFound(
    await prisma.supplierEngagement.findUnique({
      where: { id: engagementId },
      select: { id: true, divisionId: true, isActive: true, supplierId: true }
    }),
    "Supplier engagement not found."
  );
  await assertDivisionInActorOrg(actor, engagement.divisionId);
  await requireWriteAccess(actor, engagement.divisionId);

  const suspending = data.decision === "SUSPEND";
  if (suspending && !engagement.isActive) throw new ApiError(409, "This engagement is already suspended.");
  if (!suspending && engagement.isActive) throw new ApiError(409, "This engagement is already active.");

  const updated = await withAudit(
    (tx) =>
      tx.supplierEngagement.update({
        where: { id: engagement.id },
        data: suspending
          ? { isActive: false, suspendedAt: new Date(), suspendedReason: data.reason }
          : { isActive: true, suspendedAt: null, suspendedReason: null },
        include: ENGAGEMENT_INCLUDE
      }),
    (row) => {
      const context = { supplierId: row.supplierId, reason: data.reason };
      return suspending
        ? {
            actorId: actor.id,
            action: "procurement.engagement.suspend",
            entityType: "SupplierEngagement",
            entityId: row.id,
            divisionId: row.divisionId,
            context
          }
        : {
            actorId: actor.id,
            action: "procurement.engagement.restore",
            entityType: "SupplierEngagement",
            entityId: row.id,
            divisionId: row.divisionId,
            context
          };
    }
  );

  return engagementView(updated);
}

export async function createPurchaseOrder(actor: Actor, input: unknown): Promise<PurchaseOrderView> {
  const data = purchaseOrderInput.parse(input);
  await requireWriteAccess(actor, data.divisionId);
  await assertDivisionInActorOrg(actor, data.divisionId);
  const org = await actorOrg(actor);

  const engagement = requireFound(
    await prisma.supplierEngagement.findUnique({
      where: { id: data.engagementId },
      select: { id: true, divisionId: true, isActive: true }
    }),
    "Supplier engagement not found."
  );
  if (engagement.divisionId !== data.divisionId) {
    throw new ApiError(400, "That supplier engagement belongs to another division.");
  }
  if (!engagement.isActive) {
    throw new ApiError(409, "This supplier is suspended for the division, so no new order can be raised.");
  }

  const reference = data.reference.trim();
  const clash = await prisma.purchaseOrder.findFirst({
    where: { divisionId: data.divisionId, reference },
    select: { id: true }
  });
  if (clash) throw new ApiError(409, "Another order in this division already uses that reference.");

  const lines = await Promise.all(
    data.lines.map(async (line) => {
      const quantity = rule(() => assertExactOrderedQuantity(line.quantity));
      const unitPrice = rule(() => assertExactUnitPrice(line.unitPrice));
      let inventoryItemId: string | null = null;
      if (line.inventoryItemId) {
        const item = requireFound(
          await prisma.inventoryItem.findUnique({
            where: { id: line.inventoryItemId },
            select: { id: true, divisionId: true, unit: true }
          }),
          "Inventory item not found."
        );
        if (item.divisionId !== data.divisionId) {
          throw new ApiError(400, "That inventory item belongs to another division.");
        }
        // Ordering in a unit the item is not held in would make the receipt ambiguous,
        // so the mismatch is refused here rather than at the goods-in door.
        rule(() => assertUnitMatches(line.unit, item.unit));
        inventoryItemId = item.id;
      }
      return {
        inventoryItemId,
        description: line.description.trim(),
        quantity: normaliseOrderedQuantity(quantity),
        unit: line.unit.trim(),
        unitPrice: normaliseUnitPrice(unitPrice),
        notes: line.notes?.trim() || null
      };
    })
  );

  const expectedAt = data.expectedAt ? parseDate(data.expectedAt, "expectedAt") : null;

  const created = await withAudit(
    (tx) =>
      tx.purchaseOrder.create({
        data: {
          divisionId: data.divisionId,
          engagementId: engagement.id,
          reference,
          // Server-owned: the organisation's currency. Accepting one from the client
          // would let an order be denominated in something no exchange rate exists for.
          currency: org.currency,
          expectedAt,
          notes: data.notes?.trim() || null,
          requestedById: actor.id,
          lines: { create: lines }
        },
        include: ORDER_INCLUDE
      }),
    (order) => ({
      actorId: actor.id,
      action: "procurement.order.create",
      entityType: "PurchaseOrder",
      entityId: order.id,
      divisionId: order.divisionId,
      context: {
        reference: order.reference,
        engagementId: order.engagementId,
        lineCount: order.lines.length,
        currency: order.currency
      }
    })
  );

  return orderView(created);
}

export type PurchaseOrderFilters = { divisionId?: string; status?: string; supplierId?: string };

export async function listPurchaseOrders(actor: Actor, filters: PurchaseOrderFilters) {
  if (filters.divisionId) await requireReadAccess(actor, filters.divisionId);
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to read procurement records.");
  const org = await actorOrg(actor);

  const where: Prisma.PurchaseOrderWhereInput = {
    ...divisionScope(await visibleDivisionIds(actor)),
    division: { orgId: org.id }
  };
  if (filters.divisionId) where.divisionId = filters.divisionId;
  if (filters.status) where.status = filters.status as Prisma.EnumPurchaseOrderStatusFilter;
  if (filters.supplierId) where.engagement = { supplierId: filters.supplierId };

  const rows = await prisma.purchaseOrder.findMany({
    where,
    include: ORDER_INCLUDE,
    orderBy: [{ createdAt: "desc" }]
  });
  const orders = rows.map(orderView);

  return {
    orders,
    summary: {
      orderCount: orders.length,
      awaitingDecisionCount: orders.filter((order) => order.status === "PENDING").length,
      approvedCount: orders.filter((order) => order.status === "APPROVED").length,
      partiallyReceivedCount: orders.filter((order) => order.progress.partiallyReceived).length,
      /** Orders whose lines have no value yet, rather than a value of zero. */
      withoutLinesCount: orders.filter((order) => order.progress.orderedValue === null).length
    }
  };
}

async function loadOrder(actor: Actor, orderId: string): Promise<OrderWithRefs> {
  const order = requireFound(
    await prisma.purchaseOrder.findUnique({ where: { id: orderId }, include: ORDER_INCLUDE }),
    "Purchase order not found."
  );
  await assertDivisionInActorOrg(actor, order.divisionId);
  await requireReadAccess(actor, order.divisionId);
  return order;
}

export async function purchaseOrderDetail(actor: Actor, orderId: string): Promise<PurchaseOrderView> {
  return orderView(await loadOrder(actor, orderId));
}

export async function submitPurchaseOrder(actor: Actor, orderId: string): Promise<PurchaseOrderView> {
  const order = await loadOrder(actor, orderId);
  await requireWriteAccess(actor, order.divisionId);

  rule(() => assertTransition(order.status, { from: ["PLANNED"], to: "PENDING", verb: "submitted" }));
  if (order.lines.length === 0) {
    throw new ApiError(400, "An order with no lines cannot be submitted for approval.");
  }
  const engagement = requireFound(
    await prisma.supplierEngagement.findUnique({
      where: { id: order.engagementId },
      select: { isActive: true }
    }),
    "Supplier engagement not found."
  );
  if (!engagement.isActive) {
    throw new ApiError(409, "This supplier is suspended for the division, so the order cannot be submitted.");
  }

  const updated = await withAudit(
    (tx) =>
      tx.purchaseOrder.update({
        where: { id: order.id },
        data: { status: "PENDING", submittedAt: new Date() },
        include: ORDER_INCLUDE
      }),
    (row) => ({
      actorId: actor.id,
      action: "procurement.order.submit",
      entityType: "PurchaseOrder",
      entityId: row.id,
      divisionId: row.divisionId,
      context: { reference: row.reference }
    })
  );

  return orderView(updated);
}

export async function decidePurchaseOrder(actor: Actor, orderId: string, input: unknown) {
  const data = orderDecisionInput.parse(input);
  const order = await loadOrder(actor, orderId);
  await requireWriteAccess(actor, order.divisionId);

  rule(() => assertTransition(order.status, { from: ["PENDING"], to: "APPROVED", verb: "approved or rejected" }));
  rule(() => assertSeparateDecider(order.requestedById, actor.id));
  rule(() => assertDecisionReason(data.decision as OrderDecision, data.reason));

  const approving = data.decision === "APPROVE";
  const updated = await withAudit(
    (tx) =>
      tx.purchaseOrder.update({
        where: { id: order.id },
        data: {
          status: approving ? "APPROVED" : "REJECTED",
          decidedById: actor.id,
          decidedAt: new Date(),
          decisionReason: data.reason?.trim() || null
        },
        include: ORDER_INCLUDE
      }),
    (row) => {
      const context = { reference: row.reference, reason: row.decisionReason };
      return approving
        ? {
            actorId: actor.id,
            action: "procurement.order.approve",
            entityType: "PurchaseOrder",
            entityId: row.id,
            divisionId: row.divisionId,
            context
          }
        : {
            actorId: actor.id,
            action: "procurement.order.reject",
            entityType: "PurchaseOrder",
            entityId: row.id,
            divisionId: row.divisionId,
            context
          };
    }
  );

  return orderView(updated);
}

/**
 * Abandoning an order is a status, never a delete: the record of what the farm intended
 * to buy stays. It is refused once anything has arrived, because the receipt is real
 * history and an abandoned order with stock against it would be a contradiction.
 */
export async function abortPurchaseOrder(actor: Actor, orderId: string, input: unknown) {
  const data = abortInput.parse(input);
  const order = await loadOrder(actor, orderId);
  await requireWriteAccess(actor, order.divisionId);

  rule(() =>
    assertTransition(order.status, {
      from: ["PLANNED", "PENDING", "APPROVED"],
      to: "ABORTED",
      verb: "abandoned"
    })
  );
  const arrived = order.lines.reduce((total, line) => total + receivedOnLine(line), 0);
  if (arrived > 0) {
    throw new ApiError(409, "Stock has already arrived against this order, so it cannot be abandoned.");
  }

  const updated = await withAudit(
    (tx) =>
      tx.purchaseOrder.update({
        where: { id: order.id },
        data: { status: "ABORTED", decidedById: actor.id, decidedAt: new Date(), decisionReason: data.reason },
        include: ORDER_INCLUDE
      }),
    (row) => ({
      actorId: actor.id,
      action: "procurement.order.abort",
      entityType: "PurchaseOrder",
      entityId: row.id,
      divisionId: row.divisionId,
      context: { reference: row.reference, reason: row.decisionReason }
    })
  );

  return orderView(updated);
}

/**
 * Receiving is the only thing that turns an order into stock, and it does so by writing
 * inventory movements in the same transaction as the audit event. Received quantities are
 * re-read inside the transaction: two clerks receiving the same line concurrently would
 * otherwise each see the whole quantity outstanding and both be accepted.
 */
export async function receivePurchaseOrder(actor: Actor, orderId: string, input: unknown) {
  const data = receiptInput.parse(input);
  const order = await loadOrder(actor, orderId);
  await requireWriteAccess(actor, order.divisionId);

  rule(() =>
    assertTransition(order.status, {
      from: RECEIVABLE_STATUSES,
      to: "COMPLETED",
      verb: "received against"
    })
  );

  const receivedAt = data.receivedAt ? parseDate(data.receivedAt, "receivedAt") : new Date();
  if (receivedAt.getTime() > Date.now()) {
    throw new ApiError(400, "A receipt cannot be recorded in the future.");
  }

  const byLineId = new Map(order.lines.map((line) => [line.id, line]));
  const requested = data.lines.map((entry) => {
    const line = byLineId.get(entry.lineId);
    if (!line) throw new NotFoundError("Purchase order line not found on this order.");
    return { line, quantity: rule(() => assertExactOrderedQuantity(entry.quantity)) };
  });

  const outcome = await withSerializable(async (tx) => {
    // Re-read inside the transaction so the outstanding quantity cannot be stale.
    const lines = await tx.purchaseOrderLine.findMany({
      where: { purchaseOrderId: order.id },
      include: { inventoryItem: { select: { id: true, unit: true } } }
    });
    const receivedByLine = new Map<string, number>();
    const movements = await tx.inventoryMovement.findMany({
      where: { purchaseOrderLineId: { in: lines.map((line) => line.id) } },
      select: { purchaseOrderLineId: true, kind: true, quantity: true }
    });
    for (const movement of movements) {
      if (!movement.purchaseOrderLineId) continue;
      if (!(INCREASING_KINDS as readonly string[]).includes(movement.kind)) continue;
      const current = receivedByLine.get(movement.purchaseOrderLineId) ?? 0;
      receivedByLine.set(movement.purchaseOrderLineId, current + toNumber(movement.quantity));
    }

    const created: { lineId: string; movementId: string; quantity: number }[] = [];
    for (const entry of requested) {
      const line = lines.find((candidate) => candidate.id === entry.line.id);
      if (!line) throw new NotFoundError("Purchase order line not found on this order.");
      const inventoryItemId = rule(() => assertLineIsReceivable(line.description, line.inventoryItemId));
      const already = receivedByLine.get(line.id) ?? 0;
      rule(() => assertReceiptWithinOrder(toNumber(line.quantity), already, entry.quantity));
      // A line ordered in a unit the item no longer uses cannot be added to its balance;
      // re-denominating an item is not a licence to mix units in one ledger.
      rule(() => assertUnitMatches(line.unit, line.inventoryItem?.unit ?? line.unit));

      const movement = await tx.inventoryMovement.create({
        data: {
          itemId: inventoryItemId,
          kind: "RECEIPT",
          quantity: entry.quantity,
          unit: line.unit,
          occurredAt: receivedAt,
          // A receipt against an approved order is a primary record: somebody took the
          // delivery. It still needs a human to confirm it (inventory's decision step).
          provenance: "PRIMARY",
          sourceRef: order.reference,
          notes: data.notes?.trim() || null,
          recordedById: actor.id,
          purchaseOrderLineId: line.id
        },
        select: { id: true }
      });
      receivedByLine.set(line.id, already + entry.quantity);
      created.push({ lineId: line.id, movementId: movement.id, quantity: entry.quantity });
    }

    const progress = orderProgress(
      lines.map((line) => ({
        orderedQuantity: toNumber(line.quantity),
        receivedQuantity: receivedByLine.get(line.id) ?? 0,
        unitPrice: toNumber(line.unitPrice)
      }))
    );
    const nextStatus = statusAfterReceipt(order.status, progress);
    if (nextStatus !== order.status) {
      await tx.purchaseOrder.update({ where: { id: order.id }, data: { status: nextStatus } });
    }

    await recordAudit(
      {
        actorId: actor.id,
        action: "procurement.order.receive",
        entityType: "PurchaseOrder",
        entityId: order.id,
        divisionId: order.divisionId,
        context: {
          reference: order.reference,
          receivedAt: receivedAt.toISOString(),
          lines: created.map((entry) => ({ lineId: entry.lineId, quantity: entry.quantity })),
          status: nextStatus
        }
      },
      tx
    );

    return { created, progress, status: nextStatus };
  });

  const refreshed = await loadOrder(actor, order.id);
  return {
    received: outcome.created,
    progress: outcome.progress,
    order: orderView(refreshed)
  };
}
