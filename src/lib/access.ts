import { prisma } from "./db";
import { ApiError } from "./errors";
import type { Actor } from "./permissions";

export type DivisionLevel = "READ" | "WRITE" | "MANAGE";

const RANK: Record<DivisionLevel, number> = { READ: 1, WRITE: 2, MANAGE: 3 };

export function hasOrgWideAccess(actor: Actor): boolean {
  return actor.role === "ADMIN" || actor.role === "EXECUTIVE";
}

/** Real sessions and AI principals carry orgId; this fallback keeps narrow fixtures honest. */
export async function actorOrgId(actor: Actor): Promise<string> {
  if (actor.orgId) return actor.orgId;
  const user = await prisma.user.findUnique({ where: { id: actor.id }, select: { orgId: true } });
  if (!user) throw new ApiError(404, "Account not found.");
  return user.orgId;
}

export async function assertDivisionAccess(
  actor: Actor,
  divisionId: string,
  level: DivisionLevel = "READ"
): Promise<void> {
  const division = await prisma.division.findUnique({ where: { id: divisionId }, select: { orgId: true } });
  if (!division) throw new ApiError(404, "Division not found.");
  if (actor.orgId && division.orgId !== actor.orgId) {
    throw new ApiError(403, "The division belongs to another organisation.");
  }
  if (hasOrgWideAccess(actor)) return;
  const access = await prisma.divisionAccess.findUnique({
    where: { userId_divisionId: { userId: actor.id, divisionId } }
  });
  if (!access || RANK[access.level] < RANK[level]) {
    throw new ApiError(403, "You do not have access to this division.");
  }
}

/** Checks another user's active account and division grant without changing the current actor. */
export async function userCanAccessDivision(
  userId: string,
  divisionId: string,
  level: DivisionLevel = "READ"
): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, role: true, isActive: true, orgId: true }
  });
  if (!user || !user.isActive) return false;
  const division = await prisma.division.findUnique({ where: { id: divisionId }, select: { orgId: true } });
  if (!division || division.orgId !== user.orgId) return false;
  if (user.role === "EXECUTIVE") return level === "READ";
  if (user.role === "ADMIN") return true;
  const access = await prisma.divisionAccess.findUnique({
    where: { userId_divisionId: { userId: user.id, divisionId } }
  });
  return Boolean(access && RANK[access.level] >= RANK[level]);
}

/** Returns null when the actor may see every division in a single-organisation fixture. */
export async function visibleDivisionIds(actor: Actor): Promise<string[] | null> {
  if (hasOrgWideAccess(actor)) {
    if (!actor.orgId) return null;
    const rows = await prisma.division.findMany({ where: { orgId: actor.orgId }, select: { id: true } });
    return rows.map((row) => row.id);
  }
  const rows = await prisma.divisionAccess.findMany({
    where: { userId: actor.id, division: actor.orgId ? { orgId: actor.orgId } : undefined },
    select: { divisionId: true }
  });
  return rows.map((row) => row.divisionId);
}

export function divisionScope(ids: string[] | null): { divisionId?: { in: string[] } } {
  if (ids === null) return {};
  return { divisionId: { in: ids } };
}
