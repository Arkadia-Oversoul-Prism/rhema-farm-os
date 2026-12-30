import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createEngagement, listEngagements, type EngagementFilters } from "@/lib/services/procurement";

export const dynamic = "force-dynamic";

function filtersFrom(url: URL): EngagementFilters {
  const params = url.searchParams;
  const filters: EngagementFilters = {};
  const divisionId = params.get("divisionId");
  if (divisionId) filters.divisionId = divisionId;
  if (params.get("activeOnly") === "true") filters.activeOnly = true;
  return filters;
}

export const GET = route(async (request) => {
  const actor = await requireActor();
  return json(await listEngagements(actor, filtersFrom(new URL(request.url))));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createEngagement(actor, await readJson(request)), 201);
});
