import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createSupplier, listSuppliers } from "@/lib/services/feed";

export const GET = route(async () => {
  const actor = await requireActor();
  return json(await listSuppliers(actor));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createSupplier(actor, await readJson(request)), 201);
});
