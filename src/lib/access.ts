import { prisma } from "./db";
import { ApiError } from "./errors";
import type { Actor } from "./permissions";

export type DivisionLevel = "READ" | "WRITE" | "MANAGE";

const RANK: Record<DivisionLevel, number> = { READ: 1, WRITE: 2, MANAGE: 3 };

export function hasOrgWideAccess(actor: Actor): boolean {
  return actor.role === "ADMIN" || actor.role === "EXECUTIVE";
}

export async function assertDivisionAccess(
  actor: Actor,
  divisionId: string,
  level: DivisionLevel = "READ"
): Promise<void> {
  if (hasOrgWideAccess(actor)) return;
  const access = await prisma.divisionAccess.findUnique({
    where: { userId_divisionId: { userId: actor.id, divisionId } }
  });
  if (!access || RANK[access.level] < RANK[level]) {
    throw new ApiError(403, "You do not have access to this division.");
  }
}

/** Returns null when the actor may see every division. */
export async function visibleDivisionIds(actor: Actor): Promise<string[] | null> {
  if (hasOrgWideAccess(actor)) return null;
  const rows = await prisma.divisionAccess.findMany({
    where: { userId: actor.id },
    select: { divisionId: true }
  });
  return rows.map((row) => row.divisionId);
}

export function divisionScope(ids: string[] | null): { divisionId?: { in: string[] } } {
  if (ids === null) return {};
  return { divisionId: { in: ids } };
}
