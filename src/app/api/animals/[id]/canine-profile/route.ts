import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { canineProfile } from "@/lib/services/canine";

export const GET = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await canineProfile(actor, id));
});
