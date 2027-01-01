import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { submitPurchaseOrder } from "@/lib/services/procurement";

export const dynamic = "force-dynamic";

export const POST = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await submitPurchaseOrder(actor, id));
});
