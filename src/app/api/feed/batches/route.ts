import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createBatch, listBatches } from "@/lib/services/feed";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const divisionId = new URL(request.url).searchParams.get("divisionId") ?? undefined;
  return json(await listBatches(actor, divisionId));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createBatch(actor, await readJson(request)), 201);
});
