import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { getIncident, updateIncident } from "@/lib/services/aquaculture";

export const GET = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await getIncident(actor, id));
});

export const PATCH = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await updateIncident(actor, id, await readJson(request)));
});
