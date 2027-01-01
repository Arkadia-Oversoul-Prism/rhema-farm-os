import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { decideEngagement } from "@/lib/services/procurement";

export const dynamic = "force-dynamic";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await decideEngagement(actor, id, await readJson(request)));
});
