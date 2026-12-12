import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createIngredient, listIngredients } from "@/lib/services/feed";

export const GET = route(async () => {
  const actor = await requireActor();
  return json(await listIngredients(actor));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createIngredient(actor, await readJson(request)), 201);
});
