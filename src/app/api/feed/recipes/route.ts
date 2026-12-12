import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createRecipe, listRecipes } from "@/lib/services/feed";

export const GET = route(async () => {
  const actor = await requireActor();
  return json(await listRecipes(actor));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createRecipe(actor, await readJson(request)), 201);
});
