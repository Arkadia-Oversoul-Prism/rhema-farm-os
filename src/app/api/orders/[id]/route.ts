import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { getOrder } from "@/lib/services/sales";

export const GET = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await getOrder(actor, id));
});
