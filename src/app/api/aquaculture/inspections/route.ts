import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { listInspections, recordInspection } from "@/lib/services/aquaculture";

function historyFilter(request: Request) {
  const params = new URL(request.url).searchParams;
  return {
    divisionId: params.get("divisionId") ?? undefined,
    unitId: params.get("unitId") ?? undefined,
    cohortId: params.get("cohortId") ?? undefined,
    limit: params.get("limit") ? Number(params.get("limit")) : undefined
  };
}

export const GET = route(async (request) => {
  const actor = await requireActor();
  return json(await listInspections(actor, historyFilter(request)));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await recordInspection(actor, await readJson(request)), 201);
});
