import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { listFacilityRegister } from "@/lib/services/facilities";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const divisionId = new URL(request.url).searchParams.get("divisionId") ?? undefined;
  return json(await listFacilityRegister(actor, divisionId));
});
