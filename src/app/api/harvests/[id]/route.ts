import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { harvestDetail } from "@/lib/services/harvests";

export const GET = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await harvestDetail(actor, id));
});
