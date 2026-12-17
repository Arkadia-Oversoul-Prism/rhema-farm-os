import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { getPendingOperation } from "@/lib/services/ai";

export const dynamic = "force-dynamic";

export const GET = route(async (_request, context) => {
  const actor = await requireActor();
  const { id } = await context.params;
  return json(await getPendingOperation(actor, id));
});
