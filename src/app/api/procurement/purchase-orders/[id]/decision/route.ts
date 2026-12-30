import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { decidePurchaseOrder } from "@/lib/services/procurement";

export const dynamic = "force-dynamic";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await decidePurchaseOrder(actor, id, await readJson(request)));
});
