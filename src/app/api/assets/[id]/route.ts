import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { updateAsset } from "@/lib/services/assets";

export const PATCH = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await updateAsset(actor, id, await readJson(request)));
});
