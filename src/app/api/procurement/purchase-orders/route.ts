import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createPurchaseOrder, listPurchaseOrders, type PurchaseOrderFilters } from "@/lib/services/procurement";

export const dynamic = "force-dynamic";

function filtersFrom(url: URL): PurchaseOrderFilters {
  const params = url.searchParams;
  const filters: PurchaseOrderFilters = {};
  const divisionId = params.get("divisionId");
  const status = params.get("status");
  const supplierId = params.get("supplierId");
  if (divisionId) filters.divisionId = divisionId;
  if (status) filters.status = status;
  if (supplierId) filters.supplierId = supplierId;
  return filters;
}

export const GET = route(async (request) => {
  const actor = await requireActor();
  return json(await listPurchaseOrders(actor, filtersFrom(new URL(request.url))));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createPurchaseOrder(actor, await readJson(request)), 201);
});
