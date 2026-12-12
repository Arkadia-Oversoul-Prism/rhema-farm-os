import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { operationalSummary } from "@/lib/services/summary";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const divisionId = new URL(request.url).searchParams.get("divisionId") ?? undefined;
  return json(await operationalSummary(actor, divisionId));
});
