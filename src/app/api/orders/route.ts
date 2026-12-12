import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createOrder, listOrders } from "@/lib/services/sales";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const params = new URL(request.url).searchParams;
  return json(
    await listOrders(actor, {
      divisionId: params.get("divisionId") ?? undefined,
      status: params.get("status") ?? undefined,
      customerId: params.get("customerId") ?? undefined,
      limit: params.get("limit") ?? undefined
    })
  );
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createOrder(actor, await readJson(request)), 201);
});
