import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { revokeAiAuthorization } from "@/lib/services/ai";

export const dynamic = "force-dynamic";

export const DELETE = route(async (request, context) => {
  const actor = await requireActor();
  const { userId } = await context.params;
  const revokeConnections = new URL(request.url).searchParams.get("revokeConnections") === "true";
  return json(await revokeAiAuthorization(actor, { userId, revokeConnections }));
});
