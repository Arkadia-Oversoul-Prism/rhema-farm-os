import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createAnimalGroup, listAnimalGroups } from "@/lib/services/animals";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const divisionId = new URL(request.url).searchParams.get("divisionId") ?? undefined;
  return json(await listAnimalGroups(actor, divisionId));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createAnimalGroup(actor, await readJson(request)), 201);
});
