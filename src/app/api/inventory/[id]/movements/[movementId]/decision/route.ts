import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { decideMovement } from "@/lib/services/inventory";

export const dynamic = "force-dynamic";

export const POST = route(async (request, context) => {
  const { id, movementId } = await context.params;
  const actor = await requireActor();
  return json(await decideMovement(actor, id, movementId, await readJson(request)));
});
