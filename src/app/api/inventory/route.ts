import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createInventoryItem, listInventory, type InventoryFilters } from "@/lib/services/inventory";

export const dynamic = "force-dynamic";

function filtersFrom(url: URL): InventoryFilters {
  const params = url.searchParams;
  const filters: InventoryFilters = {};
  const divisionId = params.get("divisionId");
  const category = params.get("category");
  const search = params.get("search");
  const belowReorder = params.get("belowReorder");
  if (divisionId) filters.divisionId = divisionId;
  if (category) filters.category = category;
  if (search) filters.search = search;
  if (belowReorder === "true") filters.belowReorder = true;
  return filters;
}

export const GET = route(async (request) => {
  const actor = await requireActor();
  return json(await listInventory(actor, filtersFrom(new URL(request.url))));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createInventoryItem(actor, await readJson(request)), 201);
});
