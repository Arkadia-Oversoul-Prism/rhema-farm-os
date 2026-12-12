import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createDivision, listDivisions } from "@/lib/services/organisation";

export const GET = route(async () => {
  const actor = await requireActor();
  return json(await listDivisions(actor));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createDivision(actor, await readJson(request)), 201);
});
