import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createBreedingEvent, listBreedingEvents } from "@/lib/services/animals";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const divisionId = new URL(request.url).searchParams.get("divisionId") ?? undefined;
  return json(await listBreedingEvents(actor, divisionId));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createBreedingEvent(actor, await readJson(request)), 201);
});
