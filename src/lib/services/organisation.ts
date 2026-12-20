import { hash } from "argon2";
import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { withAudit } from "../audit";
import { actorOrgId, assertDivisionAccess, hasOrgWideAccess, visibleDivisionIds } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { requireFound } from "./common";

function requireManage(actor: Actor): void {
  if (!hasCapability(actor, "division:manage")) {
    throw new ApiError(403, "Only the business administrator can manage organisation settings.");
  }
}

export const divisionInput = z.object({
  name: z.string().trim().min(1).max(80),
  code: z.string().trim().min(1).max(20).regex(/^[A-Za-z0-9_-]+$/, "Use letters, numbers, hyphens or underscores."),
  description: z.string().trim().max(500).optional()
});

export async function createDivision(actor: Actor, input: unknown) {
  requireManage(actor);
  const data = divisionInput.parse(input);
  const orgId = await actorOrgId(actor);
  return withAudit(
    (tx) =>
      tx.division.create({
        data: {
          orgId,
          name: data.name,
          code: data.code.toUpperCase(),
          description: data.description
        }
      }),
    (division) => ({
      actorId: actor.id,
      action: "division.create",
      entityType: "Division",
      entityId: division.id,
      context: { name: division.name, code: division.code }
    })
  );
}

export async function listDivisions(actor: Actor) {
  const ids = await visibleDivisionIds(actor);
  return prisma.division.findMany({
    where: { isActive: true, ...(ids === null ? {} : { id: { in: ids } }) },
    orderBy: { name: "asc" },
    include: { _count: { select: { locations: true, animals: true, reports: true } } }
  });
}

export const locationInput = z.object({
  divisionId: z.string().min(1),
  name: z.string().trim().min(1).max(80),
  kind: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(500).optional()
});

export async function createLocation(actor: Actor, input: unknown) {
  const data = locationInput.parse(input);
  const orgId = await actorOrgId(actor);
  await assertDivisionAccess(actor, data.divisionId, "MANAGE");
  const division = requireFound(
    await prisma.division.findFirst({ where: { id: data.divisionId, orgId } }),
    "Division not found."
  );
  return withAudit(
    (tx) =>
      tx.location.create({
        data: { divisionId: division.id, name: data.name, kind: data.kind || "FARM", notes: data.notes }
      }),
    (location) => ({
      actorId: actor.id,
      action: "location.create",
      entityType: "Location",
      entityId: location.id,
      divisionId: division.id,
      context: { name: location.name }
    })
  );
}

export async function listLocations(actor: Actor, divisionId?: string) {
  if (divisionId) {
    await assertDivisionAccess(actor, divisionId, "READ");
    return prisma.location.findMany({
      where: { divisionId },
      orderBy: { name: "asc" },
      include: { division: { select: { id: true, name: true } } }
    });
  }
  const ids = await visibleDivisionIds(actor);
  return prisma.location.findMany({
    where: ids === null ? {} : { divisionId: { in: ids } },
    orderBy: [{ divisionId: "asc" }, { name: "asc" }],
    include: { division: { select: { id: true, name: true } } }
  });
}

export const userInput = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(160),
  password: z.string().min(12, "Use at least 12 characters."),
  role: z.enum(["ADMIN", "EXECUTIVE", "OPERATIONS_MANAGER", "MARKETING"]),
  canAccessRecipes: z.boolean().optional(),
  canAccessFinance: z.boolean().optional(),
  divisionIds: z.array(z.string().min(1)).optional()
});

export async function createUser(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "user:manage")) {
    throw new ApiError(403, "Only the business administrator can create accounts.");
  }
  const data = userInput.parse(input);
  const readOnlyRole = data.role === "EXECUTIVE";
  if (readOnlyRole && (data.canAccessFinance || data.canAccessRecipes)) {
    throw new ApiError(400, "The EXECUTIVE role is read-only and cannot receive finance or recipe access.");
  }
  const orgId = await actorOrgId(actor);
  const email = data.email.toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) throw new ApiError(409, "Those account details cannot be used.");

  const divisionIds = [...new Set(data.divisionIds ?? [])];
  if (divisionIds.length > 0) {
    const count = await prisma.division.count({ where: { id: { in: divisionIds }, orgId } });
    if (count !== divisionIds.length) throw new ApiError(400, "One or more divisions do not belong to this organisation.");
  }

  return withAudit(
    async (tx) =>
      tx.user.create({
        data: {
          orgId,
          name: data.name,
          email,
          passwordHash: await hash(data.password),
          role: data.role,
          canAccessRecipes: readOnlyRole ? false : data.canAccessRecipes ?? false,
          canAccessFinance: readOnlyRole ? false : data.canAccessFinance ?? false,
          divisionAccess: {
            create: divisionIds.map((divisionId) => ({ divisionId, level: "WRITE" }))
          }
        },
        select: { id: true, name: true, email: true, role: true, isActive: true, createdAt: true }
      }),
    (user) => ({
      actorId: actor.id,
      action: "user.create",
      entityType: "User",
      entityId: user.id,
      context: { email: user.email, role: user.role }
    })
  );
}

export async function listUsers(actor: Actor) {
  if (!hasCapability(actor, "user:manage")) {
    throw new ApiError(403, "Only the business administrator can view accounts.");
  }
  return prisma.user.findMany({
    where: { orgId: await actorOrgId(actor) },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      isActive: true,
      canAccessRecipes: true,
      canAccessFinance: true,
      divisionAccess: {
        where: { division: { orgId: await actorOrgId(actor) } },
        include: { division: { select: { id: true, name: true } } }
      }
    }
  });
}

export const accessInput = z.object({
  userId: z.string().min(1),
  divisionId: z.string().min(1),
  level: z.enum(["READ", "WRITE", "MANAGE"]).optional()
});

export async function grantDivisionAccess(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "user:manage")) {
    throw new ApiError(403, "Only the business administrator can change division access.");
  }
  const data = accessInput.parse(input);
  const orgId = await actorOrgId(actor);
  requireFound(await prisma.user.findFirst({ where: { id: data.userId, orgId } }), "User not found.");
  requireFound(await prisma.division.findFirst({ where: { id: data.divisionId, orgId } }), "Division not found.");
  return withAudit(
    (tx) =>
      tx.divisionAccess.upsert({
        where: { userId_divisionId: { userId: data.userId, divisionId: data.divisionId } },
        update: { level: data.level ?? "WRITE" },
        create: { userId: data.userId, divisionId: data.divisionId, level: data.level ?? "WRITE" }
      }),
    (access) => ({
      actorId: actor.id,
      action: "division.access.grant",
      entityType: "DivisionAccess",
      entityId: access.id,
      divisionId: data.divisionId,
      context: { userId: data.userId, level: access.level }
    })
  );
}

export async function organisationOverview(actor: Actor) {
  if (!hasCapability(actor, "org:manage")) {
    throw new ApiError(403, "Only the business administrator can view organisation settings.");
  }
  const orgId = await actorOrgId(actor);
  const org = requireFound(await prisma.organisation.findUnique({ where: { id: orgId } }), "Organisation not found.");
  return {
    organisation: org,
    divisions: await prisma.division.findMany({ where: { orgId }, orderBy: { name: "asc" } }),
    locations: await prisma.location.findMany({ where: { division: { orgId } }, orderBy: { name: "asc" } }),
    users: await listUsers(actor)
  };
}

export async function resolveDivisionForActor(actor: Actor, divisionId: string) {
  const orgId = await actorOrgId(actor);
  if (hasOrgWideAccess(actor)) {
    return requireFound(await prisma.division.findFirst({ where: { id: divisionId, orgId } }), "Division not found.");
  }
  await assertDivisionAccess(actor, divisionId, "READ");
  return requireFound(await prisma.division.findFirst({ where: { id: divisionId, orgId } }), "Division not found.");
}
