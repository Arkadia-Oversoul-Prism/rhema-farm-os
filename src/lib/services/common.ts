import { Prisma } from "@prisma/client";
import { ApiError, NotFoundError } from "../errors";
import { currentTransaction, withTransaction } from "../transaction";

const RETRYABLE = new Set(["P2034"]);

/** Serializable transaction with a small retry budget for write conflicts. */
export async function withSerializable<T>(
  work: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  const ambient = currentTransaction();
  if (ambient) return work(ambient);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await withTransaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && RETRYABLE.has(error.code) && attempt < 2) {
        continue;
      }
      throw error;
    }
  }
  throw new ApiError(409, "The record changed while saving. Please retry.");
}

export function toNumber(value: Prisma.Decimal | number | null | undefined): number {
  if (value === null || value === undefined) return 0;
  return typeof value === "number" ? value : value.toNumber();
}

export function sumByKind(
  rows: { kind: string; quantity: Prisma.Decimal }[],
  positive: string[],
  negative: string[]
): number {
  return rows.reduce((total, row) => {
    const amount = toNumber(row.quantity);
    if (positive.includes(row.kind)) return total + amount;
    if (negative.includes(row.kind)) return total - amount;
    return total;
  }, 0);
}

export function requireFound<T>(value: T | null, message = "Record not found."): T {
  if (!value) throw new NotFoundError(message);
  return value;
}

export function assertPositive(value: number, field: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new ApiError(400, `${field} must be greater than zero.`);
  }
}

export function startOfDay(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

export function endOfDay(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(23, 59, 59, 999);
  return copy;
}

export function randomCode(prefix: string): string {
  const stamp = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const suffix = crypto.randomUUID().slice(0, 6).toUpperCase();
  return `${prefix}-${stamp}-${suffix}`;
}
