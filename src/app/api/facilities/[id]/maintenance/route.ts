import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { recordFacilityMaintenance } from "@/lib/services/facilities";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await recordFacilityMaintenance(actor, id, await readJson(request)), 201);
});
