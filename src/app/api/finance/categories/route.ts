import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createCategory, listCategories } from "@/lib/services/finance";

export const GET = route(async () => {
  const actor = await requireActor();
  return json(await listCategories(actor));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createCategory(actor, await readJson(request)), 201);
});
