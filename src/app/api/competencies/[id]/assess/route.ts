import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { assessCompetency } from "@/lib/services/workforce";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await assessCompetency(actor, id, await readJson(request)), 201);
});
