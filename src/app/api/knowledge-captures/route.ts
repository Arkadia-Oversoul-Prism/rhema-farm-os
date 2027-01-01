import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { listKnowledgeCaptures, recordKnowledgeCapture, type KnowledgeCaptureFilters } from "@/lib/services/ai-capture";

export const dynamic = "force-dynamic";

function filtersFrom(url: URL): KnowledgeCaptureFilters {
  const params = url.searchParams;
  const filters: KnowledgeCaptureFilters = {};
  const divisionId = params.get("divisionId");
  const provenance = params.get("provenance");
  const subjectType = params.get("subjectType");
  const subjectId = params.get("subjectId");
  if (divisionId) filters.divisionId = divisionId;
  if (provenance) filters.provenance = provenance;
  if (subjectType) filters.subjectType = subjectType;
  if (subjectId) filters.subjectId = subjectId;
  return filters;
}

export const GET = route(async (request) => {
  const actor = await requireActor();
  return json(await listKnowledgeCaptures(actor, filtersFrom(new URL(request.url))));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await recordKnowledgeCapture(actor, await readJson(request)), 201);
});
