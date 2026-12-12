import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { recordMovement } from "@/lib/services/animals";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await recordMovement(actor, id, await readJson(request)), 201);
});
