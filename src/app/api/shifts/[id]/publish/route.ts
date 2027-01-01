import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { publishShift } from "@/lib/services/workforce";

export const POST = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await publishShift(actor, id));
});
