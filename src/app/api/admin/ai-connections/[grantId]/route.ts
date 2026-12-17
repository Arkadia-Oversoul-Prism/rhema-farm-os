import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { revokeOAuthGrant } from "@/lib/services/ai";

export const dynamic = "force-dynamic";

export const DELETE = route(async (_request, context) => {
  const actor = await requireActor();
  const { grantId } = await context.params;
  return json(await revokeOAuthGrant(actor, grantId));
});
