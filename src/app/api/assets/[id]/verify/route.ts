import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { verifyAsset } from "@/lib/services/assets";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await verifyAsset(actor, id, await readJson(request)));
});
