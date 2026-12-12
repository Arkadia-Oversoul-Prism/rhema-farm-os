import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createCycle, listCycles } from "@/lib/services/aquaculture";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const unitId = new URL(request.url).searchParams.get("unitId") ?? undefined;
  return json(await listCycles(actor, unitId));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createCycle(actor, await readJson(request)), 201);
});
