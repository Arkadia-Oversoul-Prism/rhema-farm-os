import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { completeBatch } from "@/lib/services/feed";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await completeBatch(actor, id, await readJson(request)));
});
