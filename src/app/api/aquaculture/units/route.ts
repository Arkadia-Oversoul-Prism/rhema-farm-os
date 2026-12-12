import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createUnit, listUnits } from "@/lib/services/aquaculture";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const divisionId = new URL(request.url).searchParams.get("divisionId") ?? undefined;
  return json(await listUnits(actor, divisionId));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createUnit(actor, await readJson(request)), 201);
});
