import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { reviewTransaction } from "@/lib/services/finance";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await reviewTransaction(actor, id, await readJson(request)));
});
