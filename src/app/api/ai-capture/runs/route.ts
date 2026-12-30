import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { listCaptureRuns, requestCapture, type CaptureRunFilters } from "@/lib/services/ai-capture";

export const dynamic = "force-dynamic";

function filtersFrom(url: URL): CaptureRunFilters {
  const params = url.searchParams;
  const filters: CaptureRunFilters = {};
  const divisionId = params.get("divisionId");
  const outcome = params.get("outcome");
  if (divisionId) filters.divisionId = divisionId;
  if (outcome) filters.outcome = outcome;
  return filters;
}

export const GET = route(async (request) => {
  const actor = await requireActor();
  return json(await listCaptureRuns(actor, filtersFrom(new URL(request.url))));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await requestCapture(actor, await readJson(request)), 201);
});
