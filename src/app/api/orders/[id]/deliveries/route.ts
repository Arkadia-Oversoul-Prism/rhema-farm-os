import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { recordDelivery } from "@/lib/services/sales";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await recordDelivery(actor, id, await readJson(request)), 201);
});
