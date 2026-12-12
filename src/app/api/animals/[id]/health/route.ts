import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { recordHealthEvent } from "@/lib/services/animals";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await recordHealthEvent(actor, id, await readJson(request)), 201);
});
