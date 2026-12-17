import { AsyncLocalStorage } from "node:async_hooks";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";

export type TransactionClient = Prisma.TransactionClient;

type TransactionOptions = {
  isolationLevel?: Prisma.TransactionIsolationLevel;
  timeout?: number;
  maxWait?: number;
};

const storage = new AsyncLocalStorage<TransactionClient>();

export function currentTransaction(): TransactionClient | null {
  return storage.getStore() ?? null;
}

/**
 * Runs work in one database transaction. Nested calls join the transaction
 * already in progress so a multi-record operation commits or rolls back as a
 * single unit, including every audit event written by the services it calls.
 */
export async function withTransaction<T>(
  work: (tx: TransactionClient) => Promise<T>,
  options: TransactionOptions = {}
): Promise<T> {
  const existing = storage.getStore();
  if (existing) return work(existing);
  return prisma.$transaction((tx) => storage.run(tx, () => work(tx)), options);
}
