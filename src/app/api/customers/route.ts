import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createCustomer, listCustomers } from "@/lib/services/sales";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const search = new URL(request.url).searchParams.get("search") ?? undefined;
  return json(await listCustomers(actor, search));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createCustomer(actor, await readJson(request)), 201);
});
