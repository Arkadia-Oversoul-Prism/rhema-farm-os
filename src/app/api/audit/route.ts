import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { prisma } from "@/lib/db";
import { ApiError } from "@/lib/errors";

export const GET = route(async (request) => {
  const actor = await requireActor();
  if (!hasCapability(actor, "audit:read")) throw new ApiError(403, "Only management can view audit events.");
  const params = new URL(request.url).searchParams;
  const entityType = params.get("entityType") ?? undefined;
  const limit = Math.min(Number(params.get("limit") ?? 100) || 100, 500);
  return json(
    await prisma.auditEvent.findMany({
      where: { ...(actor.orgId ? { orgId: actor.orgId } : {}), ...(entityType ? { entityType } : {}) },
      orderBy: { createdAt: "desc" },
      take: limit,
      include: { actor: { select: { id: true, name: true } } }
    })
  );
});
