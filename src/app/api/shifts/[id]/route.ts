import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { readShift } from "@/lib/services/workforce";

export const GET = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await readShift(actor, id));
});
