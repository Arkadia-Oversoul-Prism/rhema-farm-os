import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createLocation, listLocations } from "@/lib/services/organisation";

export const GET = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await listLocations(actor, id));
});

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  const body = (await readJson(request)) as Record<string, unknown>;
  return json(await createLocation(actor, { ...body, divisionId: id }), 201);
});
