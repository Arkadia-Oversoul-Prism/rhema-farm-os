import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { decideFacilityMaintenance } from "@/lib/services/facilities";

export const PATCH = route(async (request, context) => {
  const { id, maintenanceId } = await context.params;
  const actor = await requireActor();
  return json(await decideFacilityMaintenance(actor, id, maintenanceId, await readJson(request)));
});
