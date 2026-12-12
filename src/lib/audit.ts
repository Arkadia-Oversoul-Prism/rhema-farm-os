import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "./db";

type Db = PrismaClient | Prisma.TransactionClient;

export type AuditInput = {
  actorId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  divisionId?: string | null;
  context?: Prisma.InputJsonValue;
};

/**
 * Runs a business mutation and its audit event in one transaction. If the audit
 * insert fails, the business change is rolled back with it.
 */
export async function withAudit<T>(
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  build: (result: T) => AuditInput
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    const result = await work(tx);
    await recordAudit(build(result), tx);
    return result;
  });
}

export async function recordAudit(input: AuditInput, db: Db = prisma): Promise<void> {
  await db.auditEvent.create({
    data: {
      actorId: input.actorId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      divisionId: input.divisionId ?? null,
      context: input.context
    }
  });
}
