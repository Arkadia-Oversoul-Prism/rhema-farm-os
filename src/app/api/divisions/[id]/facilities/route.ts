import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createFacility } from "@/lib/services/facilities";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await createFacility(actor, id, await readJson(request)), 201);
});
