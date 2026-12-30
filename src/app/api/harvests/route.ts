import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createHarvest, listHarvests, type HarvestFilters } from "@/lib/services/harvests";
import type { HarvestProvenance } from "@/lib/harvest-validation";
import type { HarvestVerification } from "@/lib/harvest-metrics";

function filtersFrom(url: URL): HarvestFilters {
  const params = url.searchParams;
  const filters: HarvestFilters = {};
  const divisionId = params.get("divisionId");
  const cycleId = params.get("cycleId");
  const provenance = params.get("provenance");
  const verification = params.get("verification");
  const from = params.get("from");
  const to = params.get("to");
  if (divisionId) filters.divisionId = divisionId;
  if (cycleId) filters.cycleId = cycleId;
  if (provenance) filters.provenance = provenance as HarvestProvenance;
  if (verification) filters.verification = verification as HarvestVerification;
  if (from) filters.from = from;
  if (to) filters.to = to;
  return filters;
}

export const GET = route(async (request) => {
  const actor = await requireActor();
  return json(await listHarvests(actor, filtersFrom(new URL(request.url))));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createHarvest(actor, await readJson(request)), 201);
});
