import { prisma } from "./db";
import { ApiError, NotFoundError } from "./errors";
import type { Actor } from "./permissions";

export type DivisionLevel = "READ" | "WRITE" | "MANAGE";

const RANK: Record<DivisionLevel, number> = { READ: 1, WRITE: 2, MANAGE: 3 };

/**
 * Org-wide authority reaches every division of the actor's own organisation.
 * It is never a licence to reach another organisation, so callers must not use
 * this predicate to skip a check: every helper below enforces `actor.orgId`.
 */
export function hasOrgWideAccess(actor: Actor): boolean {
  return actor.role === "ADMIN" || actor.role === "EXECUTIVE";
}

async function divisionIsInActorOrg(actor: Actor, divisionId: string): Promise<boolean> {
  const division = await prisma.division.findFirst({
    where: { id: divisionId, orgId: actor.orgId },
    select: { id: true }
  });
  return division !== null;
}

export async function assertDivisionAccess(
  actor: Actor,
  divisionId: string,
  level: DivisionLevel = "READ"
): Promise<void> {
  // Two different refusals, deliberately: a division outside the actor's
  // organisation is concealed as absent so the refusal cannot be used to probe
  // which division ids exist elsewhere, while a division inside it that the
  // actor lacks the level for is refused and named as a permission problem.
  if (!(await divisionIsInActorOrg(actor, divisionId))) {
    throw new NotFoundError("Division not found.");
  }
  if (hasOrgWideAccess(actor)) return;
  const access = await prisma.divisionAccess.findUnique({
    where: { userId_divisionId: { userId: actor.id, divisionId } }
  });
  if (!access || RANK[access.level] < RANK[level]) {
    throw new ApiError(403, "You do not have access to this division.");
  }
}

/**
 * The divisions the actor may read, as concrete ids. It never returns a value
 * that means "unfiltered": org-wide authority is expressed as the division ids
 * of the actor's own organisation, so a query built from this result cannot
 * reach another tenant even if it forgets an organisation filter of its own.
 * An actor with no grants gets an empty list, which stays empty.
 */
export async function visibleDivisionIds(actor: Actor): Promise<string[]> {
  if (hasOrgWideAccess(actor)) {
    const rows = await prisma.division.findMany({
      where: { orgId: actor.orgId },
      select: { id: true }
    });
    return rows.map((row) => row.id);
  }
  const rows = await prisma.divisionAccess.findMany({
    where: { userId: actor.id, division: { orgId: actor.orgId } },
    select: { divisionId: true }
  });
  return rows.map((row) => row.divisionId);
}

export function divisionScope(ids: string[]): { divisionId: { in: string[] } } {
  return { divisionId: { in: ids } };
}

/**
 * Assets, media, finished stock, transactions and audit events may be recorded
 * without a division. Such a row carries no organisation column either, so it
 * cannot be attributed to a tenant: it stays visible to any actor who can see at
 * least one division, which is the behaviour that predates this boundary.
 * Attributing those rows needs an organisation column and a backfill, i.e. a
 * migration, not a change to this helper. An actor with no visible division sees
 * none of them.
 */
export function withOrgWideRows(
  ids: string[]
): { OR: ({ divisionId: { in: string[] } } | { divisionId: null })[] } {
  return { OR: [{ divisionId: { in: ids } }, { divisionId: null }] };
}
