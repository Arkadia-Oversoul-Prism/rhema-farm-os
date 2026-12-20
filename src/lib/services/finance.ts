import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { withAudit } from "../audit";
import { actorOrgId, assertDivisionAccess, hasOrgWideAccess, visibleDivisionIds } from "../access";
import { hasCapability, isReadOnly, type Actor } from "../permissions";
import { assertPositive, requireFound, startOfDay, toNumber } from "./common";
import { parseDate } from "../http";

const methodEnum = z.enum(["CASH", "TRANSFER", "POS", "CHEQUE", "OTHER"]);

type TransactionLinks = {
  customer: { orgId: string } | null;
  supplier: { orgId: string } | null;
  order: { divisionId: string; division: { orgId: string } } | null;
  reverses: { orgId: string; divisionId: string | null } | null;
};

type TransactionWithVisibilityLinks = TransactionLinks & {
  customerId: string | null;
  supplierId: string | null;
  orderId: string | null;
  reversesTransactionId: string | null;
  recordedById: string;
  recordedBy: { id: string; name: string; orgId: string } | null;
};

export const transactionVisibilityInclude = {
  recordedBy: { select: { id: true, name: true, orgId: true } },
  customer: { select: { orgId: true } },
  supplier: { select: { orgId: true } },
  order: { select: { divisionId: true, division: { select: { orgId: true } } } },
  reverses: { select: { orgId: true, divisionId: true } }
} as const;

export function sanitizeTransaction<T extends TransactionWithVisibilityLinks>(
  actor: Actor,
  orgId: string,
  visibleDivisionIds: string[] | null,
  transaction: T
) {
  const links = transactionLinkVisibility(actor, orgId, visibleDivisionIds, transaction);
  const recorderVisible = Boolean(transaction.recordedBy && transaction.recordedBy.orgId === orgId);
  const { customer, supplier, order, reverses, ...base } = transaction;
  return {
    ...base,
    customerId: links.customerVisible ? transaction.customerId : null,
    supplierId: links.supplierVisible ? transaction.supplierId : null,
    orderId: links.orderVisible ? transaction.orderId : null,
    reversesTransactionId: links.reversalVisible ? transaction.reversesTransactionId : null,
    recordedById: recorderVisible ? transaction.recordedById : null,
    recordedBy: recorderVisible && transaction.recordedBy
      ? { id: transaction.recordedBy.id, name: transaction.recordedBy.name }
      : null
  };
}

function assertFinanceWrite(actor: Actor) {
  if (isReadOnly(actor)) throw new ApiError(403, "The EXECUTIVE role is read-only.");
  if (!hasCapability(actor, "finance:write")) throw new ApiError(403, "Financial access is restricted.");
}

export function transactionLinkVisibility(
  actor: Actor,
  orgId: string,
  visibleDivisionIds: string[] | null,
  links: TransactionLinks
) {
  const divisionVisible = (divisionId: string | null) => {
    if (divisionId === null) return hasOrgWideAccess(actor);
    return visibleDivisionIds === null || visibleDivisionIds.includes(divisionId);
  };
  return {
    customerVisible: Boolean(links.customer && links.customer.orgId === orgId),
    supplierVisible: Boolean(links.supplier && links.supplier.orgId === orgId),
    orderVisible: Boolean(
      links.order &&
        links.order.division.orgId === orgId &&
        (visibleDivisionIds === null || visibleDivisionIds.includes(links.order.divisionId))
    ),
    reversalVisible: Boolean(
      links.reverses &&
        links.reverses.orgId === orgId &&
        divisionVisible(links.reverses.divisionId)
    )
  };
}

export async function listCategories(actor: Actor) {
  if (!hasCapability(actor, "finance:read")) throw new ApiError(403, "Financial access is restricted.");
  return prisma.financialCategory.findMany({ where: { isActive: true }, orderBy: { name: "asc" } });
}

export const categoryInput = z.object({
  name: z.string().trim().min(1).max(80),
  type: z.enum(["INCOME", "EXPENSE"])
});

export async function createCategory(actor: Actor, input: unknown) {
  assertFinanceWrite(actor);
  const data = categoryInput.parse(input);
  return withAudit(
    (tx) => tx.financialCategory.create({ data }),
    (category) => ({
      actorId: actor.id,
      action: "finance.category.create",
      entityType: "FinancialCategory",
      entityId: category.id,
      context: { name: category.name, type: category.type }
    })
  );
}

export async function listAccounts(actor: Actor) {
  if (!hasCapability(actor, "finance:read")) throw new ApiError(403, "Financial access is restricted.");
  return prisma.financialAccount.findMany({ orderBy: { name: "asc" } });
}

export const transactionInput = z.object({
  accountId: z.string().optional(),
  categoryId: z.string().optional(),
  divisionId: z.string().optional(),
  type: z.enum(["INCOME", "EXPENSE"]),
  amount: z.coerce.number().positive().max(1000000000),
  currency: z.string().trim().length(3).optional(),
  occurredAt: z.string(),
  method: methodEnum.optional(),
  description: z.string().trim().min(1).max(500),
  customerId: z.string().optional(),
  supplierId: z.string().optional(),
  orderId: z.string().optional(),
  evidenceMediaIds: z.array(z.string().min(1)).max(6).optional()
});

export async function createTransaction(actor: Actor, input: unknown) {
  assertFinanceWrite(actor);
  const data = transactionInput.parse(input);
  const orgId = await actorOrgId(actor);
  assertPositive(data.amount, "Amount");
  const occurredAt = parseDate(data.occurredAt, "occurredAt");
  if (occurredAt.getFullYear() < 2000 || occurredAt.getFullYear() > 2100) {
    throw new ApiError(400, "The transaction date is outside the accepted range.");
  }
  if (data.divisionId) {
    await assertDivisionAccess(actor, data.divisionId, "WRITE");
  } else if (!hasOrgWideAccess(actor)) {
    throw new ApiError(403, "Organisation-wide transactions require organisation-wide finance access.");
  }

  if (data.categoryId) {
    const category = requireFound(await prisma.financialCategory.findUnique({ where: { id: data.categoryId } }), "Category not found.");
    if (category.type !== data.type) throw new ApiError(400, "The category does not match the transaction type.");
  }
  if (data.orderId) {
    const order = requireFound(
      await prisma.order.findFirst({
        where: { id: data.orderId, division: { orgId } },
        select: { divisionId: true }
      }),
      "Order not found."
    );
    if (data.divisionId && order.divisionId !== data.divisionId) {
      throw new ApiError(400, "The order belongs to another division.");
    }
  }
  if (data.customerId) {
    requireFound(await prisma.customer.findFirst({ where: { id: data.customerId, orgId } }), "Customer not found.");
  }
  if (data.supplierId) {
    requireFound(await prisma.supplier.findFirst({ where: { id: data.supplierId, orgId } }), "Supplier not found.");
  }

  const evidenceIds = [...new Set(data.evidenceMediaIds ?? [])];
  if (evidenceIds.length > 0) {
    const media = await prisma.media.findMany({ where: { id: { in: evidenceIds }, orgId } });
    if (media.length !== evidenceIds.length) throw new ApiError(400, "One or more evidence files were not found.");
    if (media.some((item) => item.uploadedById !== actor.id)) {
      throw new ApiError(403, "You can only attach files you uploaded.");
    }
    if (data.divisionId && media.some((item) => item.divisionId && item.divisionId !== data.divisionId)) {
      throw new ApiError(403, "An evidence file belongs to another division.");
    }
  }

  return withAudit(
    async (tx) => {
      const account = data.accountId
        ? requireFound(await tx.financialAccount.findUnique({ where: { id: data.accountId } }), "Account not found.")
        : (await tx.financialAccount.findFirst({ where: { kind: "BUSINESS" } })) ??
          (await tx.financialAccount.create({ data: { name: "Business Account", kind: "BUSINESS" } }));
      return tx.transaction.create({
        data: {
          orgId,
          accountId: account.id,
          categoryId: data.categoryId,
          divisionId: data.divisionId,
          type: data.type,
          amount: data.amount,
          currency: (data.currency ?? "NGN").toUpperCase(),
          occurredAt,
          method: data.method ?? "CASH",
          description: data.description,
          customerId: data.customerId,
          supplierId: data.supplierId,
          orderId: data.orderId,
          recordedById: actor.id,
          evidence: { connect: evidenceIds.map((id) => ({ id })) }
        }
      });
    },
    (transaction) => ({
      actorId: actor.id,
      action: "finance.transaction.create",
      entityType: "Transaction",
      entityId: transaction.id,
      divisionId: transaction.divisionId,
      context: { type: transaction.type, amount: data.amount, currency: transaction.currency }
    })
  );
}

export const transactionFilter = z.object({
  divisionId: z.string().optional(),
  type: z.enum(["INCOME", "EXPENSE"]).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  reviewStatus: z.enum(["RECORDED", "VERIFIED", "DISPUTED"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional()
});

export async function listTransactions(actor: Actor, filter: unknown = {}) {
  if (!hasCapability(actor, "finance:read")) throw new ApiError(403, "Financial access is restricted.");
  const data = transactionFilter.parse(filter);
  const orgId = await actorOrgId(actor);
  const ids = await visibleDivisionIds(actor);
  if (data.divisionId) await assertDivisionAccess(actor, data.divisionId, "READ");
  const scope = hasOrgWideAccess(actor) ? { orgId } : { orgId, divisionId: { in: ids ?? [] } };
  const evidenceWhere = hasOrgWideAccess(actor)
    ? { orgId }
    : { orgId, OR: [{ divisionId: { in: ids ?? [] } }, { divisionId: null }] };

  const transactions = await prisma.transaction.findMany({
    where: {
      ...scope,
      ...(data.divisionId ? { divisionId: data.divisionId } : {}),
      ...(data.type ? { type: data.type } : {}),
      ...(data.reviewStatus ? { reviewStatus: data.reviewStatus } : {}),
      ...(data.from || data.to
        ? {
            occurredAt: {
              ...(data.from ? { gte: startOfDay(parseDate(data.from, "from")) } : {}),
              ...(data.to ? { lte: parseDate(data.to, "to") } : {})
            }
          }
        : {})
    },
    orderBy: { occurredAt: "desc" },
    take: data.limit ?? 200,
    include: {
      division: { select: { id: true, name: true } },
      category: true,
      account: true,
      ...transactionVisibilityInclude,
      evidence: { where: evidenceWhere }
    }
  });
  return transactions.map((transaction) => sanitizeTransaction(actor, orgId, ids, transaction));
}

export async function listReversedTransactionIds(actor: Actor): Promise<Set<string>> {
  if (!hasCapability(actor, "finance:read")) throw new ApiError(403, "Financial access is restricted.");
  const orgId = await actorOrgId(actor);
  const ids = await visibleDivisionIds(actor);
  const rows = await prisma.transaction.findMany({
    where: {
      orgId,
      reversesTransactionId: { not: null },
      ...(hasOrgWideAccess(actor) ? {} : { divisionId: { in: ids ?? [] } })
    },
    select: { reversesTransactionId: true }
  });
  return new Set(
    rows.map((row) => row.reversesTransactionId).filter((id): id is string => Boolean(id))
  );
}

export const reviewInput = z.object({
  reviewStatus: z.enum(["VERIFIED", "DISPUTED"]),
  note: z.string().trim().max(500).optional()
});

export async function reviewTransaction(actor: Actor, transactionId: string, input: unknown) {
  if (isReadOnly(actor)) throw new ApiError(403, "The EXECUTIVE role is read-only.");
  if (!hasCapability(actor, "asset:verify")) {
    throw new ApiError(403, "Only management can verify financial records.");
  }
  const data = reviewInput.parse(input);
  if (data.reviewStatus === "VERIFIED" && !data.note) {
    throw new ApiError(400, "Record how the transaction was verified.");
  }
  const orgId = await actorOrgId(actor);
  const transaction = requireFound(
    await prisma.transaction.findFirst({
      where: { id: transactionId, orgId },
      include: transactionVisibilityInclude
    }),
    "Transaction not found."
  );
  if (transaction.divisionId === null && !hasOrgWideAccess(actor)) {
    throw new ApiError(404, "Transaction not found.");
  }
  if (transaction.divisionId) await assertDivisionAccess(actor, transaction.divisionId, "WRITE");
  const updated = await withAudit(
    (tx) => tx.transaction.update({ where: { id: transaction.id }, data: { reviewStatus: data.reviewStatus } }),
    (result) => ({
      actorId: actor.id,
      action: "finance.transaction.review",
      entityType: "Transaction",
      entityId: transaction.id,
      divisionId: transaction.divisionId,
      context: { reviewStatus: result.reviewStatus, note: data.note ?? null }
    })
  );
  return sanitizeTransaction(actor, orgId, await visibleDivisionIds(actor), { ...transaction, ...updated });
}

export const reversalInput = z.object({
  reason: z.string().trim().min(3).max(500),
  occurredAt: z.string().optional()
});

export async function reverseTransaction(actor: Actor, transactionId: string, input: unknown) {
  assertFinanceWrite(actor);
  const data = reversalInput.parse(input);
  const orgId = await actorOrgId(actor);
  const original = requireFound(
    await prisma.transaction.findFirst({
      where: { id: transactionId, orgId },
      include: transactionVisibilityInclude
    }),
    "Transaction not found."
  );
  if (original.divisionId === null && !hasOrgWideAccess(actor)) {
    throw new ApiError(404, "Transaction not found.");
  }
  if (original.reversesTransactionId) throw new ApiError(409, "A reversal cannot itself be reversed.");
  if (original.divisionId) {
    await assertDivisionAccess(actor, original.divisionId, "WRITE");
  }

  const ids = await visibleDivisionIds(actor);
  const links = transactionLinkVisibility(actor, orgId, ids, original);
  const hiddenRelationship =
    (original.customerId !== null && !links.customerVisible) ||
    (original.supplierId !== null && !links.supplierVisible) ||
    (original.orderId !== null && !links.orderVisible);
  if (hiddenRelationship) {
    throw new ApiError(409, "The transaction has relationships you cannot access; no reversal was created.");
  }
  if (original.divisionId && original.order && original.order.divisionId !== original.divisionId) {
    throw new ApiError(409, "The transaction order belongs to another division; no reversal was created.");
  }

  const reversal = await withAudit(
    async (tx) => {
      const already = await tx.transaction.findFirst({ where: { reversesTransactionId: original.id } });
      if (already) throw new ApiError(409, "This transaction has already been reversed.");
      return tx.transaction.create({
        data: {
          orgId: original.orgId,
          accountId: original.accountId,
          categoryId: original.categoryId,
          divisionId: original.divisionId,
          type: original.type === "INCOME" ? "EXPENSE" : "INCOME",
          amount: original.amount,
          currency: original.currency,
          occurredAt: data.occurredAt ? parseDate(data.occurredAt, "occurredAt") : new Date(),
          method: original.method,
          description: `Reversal: ${original.description}`,
          customerId: original.customerId,
          supplierId: original.supplierId,
          orderId: original.orderId,
          reviewStatus: "RECORDED",
          recordedById: actor.id,
          reversesTransactionId: original.id
        },
        include: transactionVisibilityInclude
      });
    },
    (created) => ({
      actorId: actor.id,
      action: "finance.transaction.reverse",
      entityType: "Transaction",
      entityId: created.id,
      divisionId: original.divisionId,
      context: { reverses: original.id, amount: toNumber(original.amount), reason: data.reason }
    })
  );
  return sanitizeTransaction(actor, orgId, ids, reversal);
}
