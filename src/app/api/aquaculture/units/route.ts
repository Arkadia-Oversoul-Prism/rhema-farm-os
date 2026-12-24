import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createUnit, listUnits } from "@/lib/services/aquaculture";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const params = new URL(request.url).searchParams;
  const divisionId = params.get("divisionId") ?? undefined;
  const includeHistorical = params.get("includeHistorical") === "true";
  return json(await listUnits(actor, divisionId, { includeHistorical }));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createUnit(actor, await readJson(request)), 201);
});
