import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { listFinishedGoods } from "@/lib/services/feed";

export const GET = route(async () => {
  const actor = await requireActor();
  return json(await listFinishedGoods(actor));
});
