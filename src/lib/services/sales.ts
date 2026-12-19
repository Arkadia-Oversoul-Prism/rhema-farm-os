import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { recordAudit, withAudit } from "../audit";
import { actorOrgId, assertDivisionAccess, divisionScope, hasOrgWideAccess, visibleDivisionIds } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { assertPositive, randomCode, requireFound, toNumber, withSerializable } from "./common";
import { finishedGoodBalance } from "./feed";
import { parseDate } from "../http";

const orderStatusEnum = z.enum(["ENQUIRY", "RESERVATION", "CONFIRMED", "PARTIALLY_PAID", "PAID", "FULFILLED", "CANCELLED"]);
const paymentMethodEnum = z.enum(["CASH", "TRANSFER", "POS", "CHEQUE", "OTHER"]);

export const customerInput = z.object({
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().email().max(160).optional(),
  address: z.string().trim().max(300).optional(),
  notes: z.string().trim().max(500).optional()
});

export async function createCustomer(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "sales:write")) throw new ApiError(403, "You are not allowed to record customers.");
  const data = customerInput.parse(input);
  const orgId = await actorOrgId(actor);
  return withAudit(
    (tx) => tx.customer.create({ data: { ...data, orgId, createdById: actor.id } }),
    (customer) => ({
      actorId: actor.id,
      action: "customer.create",
      entityType: "Customer",
      entityId: customer.id,
      context: { name: customer.name }
    })
  );
}

export async function listCustomers(actor: Actor, search?: string) {
  if (!hasCapability(actor, "sales:read")) throw new ApiError(403, "You are not allowed to view customers.");
  const orgId = await actorOrgId(actor);
  return prisma.customer.findMany({
    where: {
      orgId,
      ...(search ? { OR: [{ name: { contains: search, mode: "insensitive" } }, { phone: { contains: search } }] } : {})
    },
    orderBy: { createdAt: "desc" },
    take: 200,
    include: { _count: { select: { orders: true } } }
  });
}

export const productInput = z.object({
  divisionId: z.string().optional(),
  name: z.string().trim().min(1).max(120),
  sku: z.string().trim().max(40).optional(),
  category: z.enum(["LIVE_ANIMAL", "FEED", "PRODUCE", "SERVICE", "OTHER"]),
  unit: z.string().trim().max(20).optional(),
  price: z.coerce.number().positive().max(100000000),
  trackStock: z.boolean().optional(),
  finishedGoodId: z.string().optional(),
  notes: z.string().trim().max(500).optional()
});

export async function createProduct(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "sales:write")) throw new ApiError(403, "You are not allowed to manage products.");
  const data = productInput.parse(input);
  const orgId = await actorOrgId(actor);
  if (data.divisionId) await assertDivisionAccess(actor, data.divisionId, "WRITE");
  if (data.trackStock && !data.finishedGoodId) {
    throw new ApiError(400, "A stock-tracked product must be linked to finished stock.");
  }
  const finishedGood = data.finishedGoodId
    ? requireFound(
        await prisma.finishedGood.findFirst({
          where: { id: data.finishedGoodId, orgId },
          select: { id: true, divisionId: true }
        }),
        "Finished stock not found."
      )
    : null;
  if (finishedGood?.divisionId) {
    await assertDivisionAccess(actor, finishedGood.divisionId, "WRITE");
    if (data.divisionId && finishedGood.divisionId !== data.divisionId) {
      throw new ApiError(400, "The finished stock belongs to another division.");
    }
  }
  const divisionId = data.divisionId ?? finishedGood?.divisionId ?? undefined;

  return withAudit(
    async (tx) => {
      const product = await tx.product.create({
        data: {
          orgId,
          divisionId,
          name: data.name,
          sku: data.sku,
          category: data.category,
          unit: data.unit ?? "unit",
          price: data.price,
          trackStock: data.trackStock ?? false,
          notes: data.notes
        }
      });
      if (data.finishedGoodId) {
        await tx.finishedGood.update({ where: { id: data.finishedGoodId }, data: { productId: product.id } });
      }
      return product;
    },
    (product) => ({
      actorId: actor.id,
      action: "product.create",
      entityType: "Product",
      entityId: product.id,
      divisionId: product.divisionId,
      context: { name: product.name, price: product.price.toString() }
    })
  );
}

export async function listProducts(actor: Actor) {
  if (!hasCapability(actor, "sales:read")) throw new ApiError(403, "You are not allowed to view products.");
  const orgId = await actorOrgId(actor);
  const ids = await visibleDivisionIds(actor);
  const visible = ids === null ? null : new Set(ids);
  const products = await prisma.product.findMany({
    where: { orgId, isActive: true },
    orderBy: { name: "asc" },
    include: { division: { select: { id: true, name: true } }, finishedGood: true }
  });
  return products
    .filter(
      (product) =>
        (visible === null || !product.divisionId || visible.has(product.divisionId)) &&
        (visible === null || !product.finishedGood?.divisionId || visible.has(product.finishedGood.divisionId))
    )
    .map((product) => ({
      ...product,
      finishedGood: product.finishedGood?.orgId === orgId ? product.finishedGood : null
    }));
}

export const orderInput = z.object({
  customerId: z.string().min(1),
  divisionId: z.string().min(1),
  status: z.enum(["ENQUIRY", "RESERVATION", "CONFIRMED"]).optional(),
  placedAt: z.string().optional(),
  notes: z.string().trim().max(1000).optional(),
  items: z
    .array(
      z.object({
        productId: z.string().optional(),
        animalId: z.string().optional(),
        cohortId: z.string().optional(),
        description: z.string().trim().max(200).optional(),
        quantity: z.coerce.number().positive().max(100000).optional(),
        unitPrice: z.coerce.number().nonnegative().max(100000000).optional()
      })
    )
    .min(1)
    .max(50)
});

export async function createOrder(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "sales:write")) throw new ApiError(403, "You are not allowed to record orders.");
  const data = orderInput.parse(input);
  const orgId = await actorOrgId(actor);
  await assertDivisionAccess(actor, data.divisionId, "WRITE");
  requireFound(await prisma.customer.findFirst({ where: { id: data.customerId, orgId } }), "Customer not found.");

  const status = data.status ?? "ENQUIRY";
  type PreparedLine = {
    productId?: string;
    animalId?: string;
    cohortId?: string;
    description: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  };
  const prepared: PreparedLine[] = [];

  for (const item of data.items) {
    let description = item.description;
    let unitPrice = item.unitPrice;
    const quantity = item.quantity ?? 1;

    if (item.productId) {
      const product = requireFound(
        await prisma.product.findFirst({
          where: { id: item.productId, orgId },
          include: { finishedGood: { select: { divisionId: true } } }
        }),
        "Product not found."
      );
      if (product.divisionId && product.divisionId !== data.divisionId) {
        throw new ApiError(400, "A product belongs to another division.");
      }
      if (product.finishedGood?.divisionId && product.finishedGood.divisionId !== data.divisionId) {
        throw new ApiError(400, "A product's finished stock belongs to another division.");
      }
      description = description ?? product.name;
      unitPrice = unitPrice ?? toNumber(product.price);
    }
    if (item.animalId) {
      const animal = requireFound(await prisma.animal.findUnique({ where: { id: item.animalId } }), "Animal not found.");
      if (animal.divisionId !== data.divisionId) throw new ApiError(400, "An animal belongs to another division.");
      if (animal.status === "SOLD" || animal.status === "DECEASED") throw new ApiError(409, "That animal is no longer available.");
      if (status !== "ENQUIRY" && animal.status !== "AVAILABLE" && animal.status !== "RESERVED") {
        throw new ApiError(409, "That animal is not available for sale.");
      }
      description = description ?? `${animal.tag}${animal.name ? ` — ${animal.name}` : ""}`;
      unitPrice = unitPrice ?? (animal.price ? toNumber(animal.price) : undefined);
    }
    if (item.cohortId) {
      const cohort = requireFound(
        await prisma.fishCohort.findUnique({ where: { id: item.cohortId }, include: { cycle: { include: { unit: true } } } }),
        "Cohort not found."
      );
      if (cohort.cycle.unit.divisionId !== data.divisionId) throw new ApiError(400, "A cohort belongs to another division.");
      if (quantity > cohort.currentQuantity) throw new ApiError(400, "The order exceeds the recorded stock in that cohort.");
      description = description ?? `${cohort.label} (${cohort.stage})`;
    }
    if (unitPrice === undefined) throw new ApiError(400, "A price is required for each order line.");
    if (!description) throw new ApiError(400, "A description is required for each order line.");

    prepared.push({
      productId: item.productId,
      animalId: item.animalId,
      cohortId: item.cohortId,
      description,
      quantity,
      unitPrice,
      lineTotal: Number((quantity * unitPrice).toFixed(2))
    });
  }

  const total = prepared.reduce((sum, line) => sum + line.lineTotal, 0);

  return withSerializable(async (tx) => {
    const created = await tx.order.create({
      data: {
        orderNumber: randomCode("ORD"),
        customerId: data.customerId,
        divisionId: data.divisionId,
        status,
        placedAt: data.placedAt ? parseDate(data.placedAt, "placedAt") : new Date(),
        notes: data.notes,
        totalAmount: total,
        createdById: actor.id,
        items: {
          create: prepared.map((line) => ({
            productId: line.productId,
            animalId: line.animalId,
            cohortId: line.cohortId,
            description: line.description,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            lineTotal: line.lineTotal
          }))
        }
      },
      include: { items: true }
    });

    if (status === "RESERVATION" || status === "CONFIRMED") {
      for (const line of prepared) {
        if (line.animalId) {
          await tx.animal.update({ where: { id: line.animalId }, data: { status: "RESERVED" } });
        }
      }
    }
    await recordAudit(
      {
        actorId: actor.id,
        action: "order.create",
        entityType: "Order",
        entityId: created.id,
        divisionId: created.divisionId,
        context: { orderNumber: created.orderNumber, status: created.status, total }
      },
      tx
    );
    return created;
  });
}

export async function getOrder(actor: Actor, orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      customer: true,
      division: { select: { id: true, name: true } },
      items: {
        include: {
          product: true,
          animal: { select: { id: true, tag: true, name: true, status: true, divisionId: true } },
          cohort: { include: { cycle: { select: { unit: { select: { divisionId: true } } } } } }
        }
      },
      payments: { orderBy: { paidAt: "desc" } },
      deliveries: { orderBy: { createdAt: "desc" } }
    }
  });
  const found = requireFound(order, "Order not found.");
  await assertDivisionAccess(actor, found.divisionId, "READ");
  const orgId = await actorOrgId(actor);
  if (found.customer.orgId !== orgId) throw new ApiError(404, "Order not found.");
  const ids = await visibleDivisionIds(actor);
  const visible = ids === null ? null : new Set(ids);
  return {
    ...found,
    items: found.items.map((item) => {
      const productVisible = Boolean(
        item.product &&
          item.product.orgId === orgId &&
          (!item.product.divisionId || visible === null || visible.has(item.product.divisionId))
      );
      const animalVisible = Boolean(
        item.animal && (visible === null || visible.has(item.animal.divisionId))
      );
      const cohortDivisionId = item.cohort?.cycle.unit.divisionId;
      const cohortVisible = Boolean(
        item.cohort && (visible === null || (cohortDivisionId !== undefined && visible.has(cohortDivisionId)))
      );
      return {
        ...item,
        productId: productVisible ? item.productId : null,
        product: productVisible ? item.product : null,
        animalId: animalVisible ? item.animalId : null,
        animal: animalVisible && item.animal
          ? { id: item.animal.id, tag: item.animal.tag, name: item.animal.name, status: item.animal.status }
          : null,
        cohortId: cohortVisible ? item.cohortId : null,
        cohort: cohortVisible && item.cohort
          ? {
              id: item.cohort.id,
              cycleId: item.cohort.cycleId,
              label: item.cohort.label,
              quantity: item.cohort.quantity,
              currentQuantity: item.cohort.currentQuantity,
              avgWeightG: item.cohort.avgWeightG,
              stage: item.cohort.stage,
              stockedAt: item.cohort.stockedAt,
              notes: item.cohort.notes,
              createdAt: item.cohort.createdAt
            }
          : null
      };
    })
  };
}

export const paymentInput = z.object({
  amount: z.coerce.number().positive().max(100000000),
  method: paymentMethodEnum.optional(),
  reference: z.string().trim().max(80).optional(),
  paidAt: z.string().optional(),
  notes: z.string().trim().max(500).optional()
});

export async function addPayment(actor: Actor, orderId: string, input: unknown) {
  if (!hasCapability(actor, "sales:write")) throw new ApiError(403, "You are not allowed to record payments.");
  const data = paymentInput.parse(input);
  const orgId = await actorOrgId(actor);
  assertPositive(data.amount, "Amount");

  return withSerializable(async (tx) => {
    const order = requireFound(await tx.order.findUnique({ where: { id: orderId } }), "Order not found.");
    await assertDivisionAccess(actor, order.divisionId, "WRITE");
    if (order.status === "CANCELLED") throw new ApiError(409, "A cancelled order cannot take payment.");

    const paid = toNumber(order.amountPaid);
    const total = toNumber(order.totalAmount);
    if (paid + data.amount > total + 0.005) {
      throw new ApiError(400, "The payment exceeds the outstanding balance.");
    }

    const paidAt = data.paidAt ? parseDate(data.paidAt, "paidAt") : new Date();
    const payment = await tx.payment.create({
      data: {
        orderId: order.id,
        amount: data.amount,
        method: data.method ?? "CASH",
        reference: data.reference,
        paidAt,
        notes: data.notes,
        recordedById: actor.id
      }
    });

    const newPaid = Number((paid + data.amount).toFixed(2));
    const nextStatus = newPaid + 0.005 >= total ? "PAID" : "PARTIALLY_PAID";
    const updated = await tx.order.update({
      where: { id: order.id },
      data: {
        amountPaid: newPaid,
        status: order.status === "FULFILLED" ? "FULFILLED" : nextStatus
      }
    });

    const account =
      (await tx.financialAccount.findFirst({ where: { kind: "BUSINESS" } })) ??
      (await tx.financialAccount.create({ data: { name: "Business Account", kind: "BUSINESS" } }));
    const category =
      (await tx.financialCategory.findFirst({ where: { name: "Sales", type: "INCOME" } })) ??
      (await tx.financialCategory.create({ data: { name: "Sales", type: "INCOME" } }));

    const transaction = await tx.transaction.create({
      data: {
        orgId,
        accountId: account.id,
        categoryId: category.id,
        divisionId: order.divisionId,
        type: "INCOME",
        amount: data.amount,
        currency: "NGN",
        occurredAt: paidAt,
        method: data.method ?? "CASH",
        description: `Payment for ${order.orderNumber}`,
        customerId: order.customerId,
        orderId: order.id,
        reviewStatus: "RECORDED",
        recordedById: actor.id
      }
    });

    await recordAudit(
      {
        actorId: actor.id,
        action: "order.payment.record",
        entityType: "Payment",
        entityId: payment.id,
        divisionId: updated.divisionId,
        context: { orderId: updated.id, amount: data.amount, status: updated.status }
      },
      tx
    );
    return { payment, order: updated, transaction };
  });
}

async function fulfilWithinTransaction(tx: Prisma.TransactionClient, actor: Actor, orderId: string) {
  const order = requireFound(
    await tx.order.findUnique({ where: { id: orderId }, include: { items: true, division: true } }),
    "Order not found."
  );
  await assertDivisionAccess(actor, order.divisionId, "WRITE");
  if (order.status === "FULFILLED") throw new ApiError(409, "This order has already been fulfilled.");
  if (order.status === "CANCELLED") throw new ApiError(409, "A cancelled order cannot be fulfilled.");
  if (order.status === "ENQUIRY" || order.status === "RESERVATION") {
    throw new ApiError(409, "Confirm the order before fulfilment.");
  }

  for (const item of order.items) {
    if (item.animalId) {
      const animal = requireFound(await tx.animal.findUnique({ where: { id: item.animalId } }), "Animal not found.");
      if (animal.divisionId !== order.divisionId) {
        throw new ApiError(409, "An animal on this order belongs to another division.");
      }
      if (animal.status === "SOLD") throw new ApiError(409, "An animal on this order has already been sold.");
      if (animal.status === "DECEASED") throw new ApiError(409, "An animal on this order is recorded as deceased.");
      await tx.animal.update({ where: { id: animal.id }, data: { status: "SOLD", forSale: false } });
      await tx.animalMovement.create({
        data: {
          animalId: animal.id,
          fromLocationId: animal.locationId,
          reason: `Sale ${order.orderNumber}`,
          recordedById: actor.id
        }
      });
    }
    if (item.cohortId) {
      const cohort = requireFound(
        await tx.fishCohort.findUnique({
          where: { id: item.cohortId },
          include: { cycle: { include: { unit: true } } }
        }),
        "Cohort not found."
      );
      if (cohort.cycle.unit.divisionId !== order.divisionId) {
        throw new ApiError(409, "A cohort on this order belongs to another division.");
      }
      const quantity = toNumber(item.quantity);
      if (quantity > cohort.currentQuantity) throw new ApiError(409, "The cohort no longer has enough stock.");
      await tx.fishCohort.update({
        where: { id: cohort.id },
        data: { currentQuantity: cohort.currentQuantity - quantity }
      });
    }
    if (item.productId) {
      const product = requireFound(
        await tx.product.findFirst({ where: { id: item.productId, orgId: order.division.orgId }, include: { finishedGood: true } }),
        "Product not found."
      );
      if (product.divisionId && product.divisionId !== order.divisionId) {
        throw new ApiError(409, "A product belongs to another division.");
      }
      if (product.finishedGood?.divisionId && product.finishedGood.divisionId !== order.divisionId) {
        throw new ApiError(409, "A product's finished stock belongs to another division.");
      }
      if (product.trackStock) {
        const finishedGoodId = product.finishedGood?.id;
        if (!finishedGoodId) throw new ApiError(409, "This product has no linked finished stock.");
        const movements = await tx.stockMovement.findMany({
          where: { finishedGoodId, orgId: order.division.orgId, divisionId: order.divisionId },
          select: { kind: true, quantity: true }
        });
        const balance = movements.reduce((total, row) => {
          const value = toNumber(row.quantity);
          if (row.kind === "FINISHED_IN" || row.kind === "ADJUSTMENT") return total + value;
          if (row.kind === "FINISHED_OUT") return total - value;
          return total;
        }, 0);
        const quantity = toNumber(item.quantity);
        if (balance + 0.0001 < quantity) throw new ApiError(409, "There is not enough finished stock for this order.");
        await tx.stockMovement.create({
          data: {
            orgId: order.division.orgId,
            kind: "FINISHED_OUT",
            finishedGoodId,
            divisionId: order.divisionId,
            quantity,
            unit: product.unit,
            refType: "Order",
            refId: order.id,
            recordedById: actor.id
          }
        });
      }
    }
  }

  return tx.order.update({ where: { id: order.id }, data: { status: "FULFILLED" } });
}

export async function fulfilOrder(actor: Actor, orderId: string) {
  if (!hasCapability(actor, "sales:write")) throw new ApiError(403, "You are not allowed to fulfil orders.");
  return withSerializable(async (tx) => {
    const order = await fulfilWithinTransaction(tx, actor, orderId);
    await recordAudit(
      {
        actorId: actor.id,
        action: "order.fulfil",
        entityType: "Order",
        entityId: order.id,
        divisionId: order.divisionId,
        context: { orderNumber: order.orderNumber }
      },
      tx
    );
    return order;
  });
}

export const deliveryInput = z.object({
  status: z.enum(["PENDING", "IN_TRANSIT", "DELIVERED", "FAILED"]),
  deliveredAt: z.string().optional(),
  recipient: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(1000).optional()
});

export async function recordDelivery(actor: Actor, orderId: string, input: unknown) {
  if (!hasCapability(actor, "sales:write")) throw new ApiError(403, "You are not allowed to record deliveries.");
  const data = deliveryInput.parse(input);

  return withSerializable(async (tx) => {
    const order = requireFound(await tx.order.findUnique({ where: { id: orderId } }), "Order not found.");
    await assertDivisionAccess(actor, order.divisionId, "WRITE");
    const deliveredAt = data.status === "DELIVERED" ? (data.deliveredAt ? parseDate(data.deliveredAt, "deliveredAt") : new Date()) : null;

    const delivery = await tx.delivery.create({
      data: {
        orderId: order.id,
        status: data.status,
        deliveredAt,
        recipient: data.recipient,
        notes: data.notes,
        recordedById: actor.id
      }
    });
    const updatedOrder = data.status === "DELIVERED" ? await fulfilWithinTransaction(tx, actor, order.id) : order;
    await recordAudit(
      {
        actorId: actor.id,
        action: "order.delivery.record",
        entityType: "Delivery",
        entityId: delivery.id,
        divisionId: updatedOrder.divisionId,
        context: { orderId: updatedOrder.id, status: data.status }
      },
      tx
    );
    return { delivery, order: updatedOrder };
  });
}

export async function cancelOrder(actor: Actor, orderId: string) {
  if (!hasCapability(actor, "sales:write")) throw new ApiError(403, "You are not allowed to cancel orders.");
  return withSerializable(async (tx) => {
    const order = requireFound(await tx.order.findUnique({ where: { id: orderId }, include: { items: true } }), "Order not found.");
    await assertDivisionAccess(actor, order.divisionId, "WRITE");
    if (order.status === "FULFILLED") throw new ApiError(409, "A fulfilled order cannot be cancelled.");
    if (order.status === "CANCELLED") return order;
    for (const item of order.items) {
      if (item.animalId) {
        const animal = await tx.animal.findUnique({ where: { id: item.animalId } });
        if (animal && animal.divisionId !== order.divisionId) {
          throw new ApiError(409, "An animal on this order belongs to another division.");
        }
        if (animal?.status === "RESERVED") {
          await tx.animal.update({ where: { id: animal.id }, data: { status: "AVAILABLE" } });
        }
      }
    }
    const cancelled = await tx.order.update({ where: { id: order.id }, data: { status: "CANCELLED" } });
    await recordAudit(
      {
        actorId: actor.id,
        action: "order.cancel",
        entityType: "Order",
        entityId: cancelled.id,
        divisionId: cancelled.divisionId,
        context: { orderNumber: cancelled.orderNumber }
      },
      tx
    );
    return cancelled;
  });
}

export const orderFilter = z.object({
  divisionId: z.string().optional(),
  status: orderStatusEnum.optional(),
  customerId: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional()
});

export async function listOrders(actor: Actor, filter: unknown = {}) {
  if (!hasCapability(actor, "sales:read")) throw new ApiError(403, "You are not allowed to view orders.");
  const data = orderFilter.parse(filter);
  const orgId = await actorOrgId(actor);
  const ids = await visibleDivisionIds(actor);
  const visible = ids === null ? null : new Set(ids);
  if (data.divisionId) await assertDivisionAccess(actor, data.divisionId, "READ");
  const orders = await prisma.order.findMany({
    where: {
      ...(data.divisionId ? { divisionId: data.divisionId } : divisionScope(ids)),
      customer: { orgId },
      ...(data.status ? { status: data.status } : {}),
      ...(data.customerId ? { customerId: data.customerId } : {})
    },
    orderBy: { placedAt: "desc" },
    take: data.limit ?? 100,
    include: {
      customer: { select: { id: true, name: true, phone: true } },
      division: { select: { id: true, name: true } },
      items: {
        include: {
          product: { select: { orgId: true, divisionId: true } },
          animal: { select: { divisionId: true } },
          cohort: { select: { cycle: { select: { unit: { select: { divisionId: true } } } } } }
        }
      },
      deliveries: { orderBy: { createdAt: "desc" }, take: 1 }
    }
  });
  return orders.map((order) => ({
    ...order,
    items: order.items.map((item) => {
      const productVisible = Boolean(
        item.product &&
          item.product.orgId === orgId &&
          (!item.product.divisionId || visible === null || visible.has(item.product.divisionId))
      );
      const animalVisible = Boolean(
        item.animal && (visible === null || visible.has(item.animal.divisionId))
      );
      const cohortDivisionId = item.cohort?.cycle.unit.divisionId;
      const cohortVisible = Boolean(
        item.cohort && (visible === null || (cohortDivisionId !== undefined && visible.has(cohortDivisionId)))
      );
      return {
        id: item.id,
        orderId: item.orderId,
        productId: productVisible ? item.productId : null,
        animalId: animalVisible ? item.animalId : null,
        cohortId: cohortVisible ? item.cohortId : null,
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        lineTotal: item.lineTotal
      };
    })
  }));
}
