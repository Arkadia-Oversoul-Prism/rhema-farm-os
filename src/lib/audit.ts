import { AsyncLocalStorage } from "node:async_hooks";
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "./db";
import { currentTransaction, withTransaction, type TransactionClient } from "./transaction";

type Db = PrismaClient | TransactionClient;

export type AuditInput = {
  orgId?: string | null;
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  divisionId?: string | null;
  source?: string | null;
  requestId?: string | null;
  context?: Prisma.InputJsonValue;
};

export type AuditContext = {
  source?: string;
  requestId?: string;
  orgId?: string;
  operationId?: string;
  importBatchId?: string;
  confirmationId?: string;
  before?: unknown;
  after?: unknown;
  extra?: Record<string, unknown>;
};

const contextStorage = new AsyncLocalStorage<AuditContext>();

/**
 * Attributes every audit event written inside `work` to the authenticated
 * human's AI request: the originating client, request reference and any
 * before/after change record. The business mutation and the enriched audit
 * event still commit in one transaction.
 */
export function withAuditContext<T>(context: AuditContext, work: () => Promise<T>): Promise<T> {
  const parent = contextStorage.getStore();
  return contextStorage.run(
    {
      ...parent,
      ...context,
      extra: { ...parent?.extra, ...context.extra }
    },
    work
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function enrichContext(
  base: Prisma.InputJsonValue | undefined,
  context: AuditContext | undefined
): Prisma.InputJsonValue | undefined {
  if (!context) return base;
  const added = Object.fromEntries(
    Object.entries({
      orgId: context.orgId,
      aiClient: context.source,
      requestId: context.requestId,
      operationId: context.operationId,
      importBatchId: context.importBatchId,
      confirmationId: context.confirmationId,
      before: context.before,
      after: context.after,
      ...context.extra
    }).filter(([, value]) => value !== undefined)
  );
  if (Object.keys(added).length === 0) return base;
  if (isPlainObject(base)) {
    return { ...base, ...added } as Prisma.InputJsonValue;
  }
  if (base === undefined) return added as Prisma.InputJsonValue;
  return { value: base, ...added } as Prisma.InputJsonValue;
}

/**
 * Runs a business mutation and its audit event in one transaction. If the audit
 * insert fails, the business change is rolled back with it. A transaction
 * already in progress (for example a governed bulk operation) is reused.
 */
export async function withAudit<T>(
  work: (tx: TransactionClient) => Promise<T>,
  build: (result: T) => AuditInput
): Promise<T> {
  return withTransaction(async (tx) => {
    const result = await work(tx);
    await recordAudit(build(result), tx);
    return result;
  });
}

export async function recordAudit(input: AuditInput, db?: Db): Promise<void> {
  const context = contextStorage.getStore();
  const target = db ?? currentTransaction() ?? prisma;
  let orgId = input.orgId ?? context?.orgId ?? null;
  if (!orgId && input.actorId) {
    const actor = await target.user.findUnique({ where: { id: input.actorId }, select: { orgId: true } });
    orgId = actor?.orgId ?? null;
  }
  await target.auditEvent.create({
    data: {
      orgId,
      actorId: input.actorId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      divisionId: input.divisionId ?? null,
      source: input.source ?? context?.source ?? null,
      requestId: input.requestId ?? context?.requestId ?? null,
      context: enrichContext(input.context, context)
    }
  });
}
