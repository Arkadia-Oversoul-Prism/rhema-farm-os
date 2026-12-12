import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { updateIncident } from "@/lib/services/aquaculture";

export const PATCH = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await updateIncident(actor, id, await readJson(request)));
});
