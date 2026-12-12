import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { listStockMovements } from "@/lib/services/feed";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const params = new URL(request.url).searchParams;
  return json(
    await listStockMovements(actor, {
      ingredientId: params.get("ingredientId") ?? undefined,
      finishedGoodId: params.get("finishedGoodId") ?? undefined
    })
  );
});
