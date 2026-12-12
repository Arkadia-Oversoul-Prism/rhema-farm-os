import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { recordIngredientStock } from "@/lib/services/feed";

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await recordIngredientStock(actor, await readJson(request)), 201);
});
