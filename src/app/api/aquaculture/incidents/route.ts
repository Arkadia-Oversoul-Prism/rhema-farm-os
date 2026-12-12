import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createIncident, listIncidents } from "@/lib/services/aquaculture";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const params = new URL(request.url).searchParams;
  return json(
    await listIncidents(actor, {
      unitId: params.get("unitId") ?? undefined,
      status: params.get("status") ?? undefined
    })
  );
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createIncident(actor, await readJson(request)), 201);
});
