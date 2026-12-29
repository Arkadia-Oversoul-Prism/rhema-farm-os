import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { facilityDetail, updateFacility } from "@/lib/services/facilities";

export const GET = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await facilityDetail(actor, id));
});

export const PATCH = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await updateFacility(actor, id, await readJson(request)));
});
