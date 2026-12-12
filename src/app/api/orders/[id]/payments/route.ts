import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { addPayment } from "@/lib/services/sales";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await addPayment(actor, id, await readJson(request)), 201);
});
