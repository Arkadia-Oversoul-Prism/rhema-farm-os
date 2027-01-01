import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { decideHarvest } from "@/lib/services/harvests";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await decideHarvest(actor, id, await readJson(request)));
});
