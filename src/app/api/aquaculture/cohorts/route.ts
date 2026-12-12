import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createCohort, listCohorts } from "@/lib/services/aquaculture";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const cycleId = new URL(request.url).searchParams.get("cycleId");
  if (!cycleId) return json({ error: "cycleId is required." }, 400);
  return json(await listCohorts(actor, cycleId));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createCohort(actor, await readJson(request)), 201);
});
