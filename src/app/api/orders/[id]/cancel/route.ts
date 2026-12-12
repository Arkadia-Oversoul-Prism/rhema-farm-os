import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { cancelOrder } from "@/lib/services/sales";

export const POST = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await cancelOrder(actor, id));
});
