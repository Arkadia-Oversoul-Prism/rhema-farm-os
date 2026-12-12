import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createProduct, listProducts } from "@/lib/services/sales";

export const GET = route(async () => {
  const actor = await requireActor();
  return json(await listProducts(actor));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createProduct(actor, await readJson(request)), 201);
});
