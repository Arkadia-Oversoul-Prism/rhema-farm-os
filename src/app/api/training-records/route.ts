import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { listTraining, recordTraining } from "@/lib/services/workforce";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const params = new URL(request.url).searchParams;
  return json(
    await listTraining(actor, {
      userId: params.get("userId") ?? undefined,
      divisionId: params.get("divisionId") ?? undefined,
      limit: params.get("limit") ?? undefined
    })
  );
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await recordTraining(actor, await readJson(request)), 201);
});
