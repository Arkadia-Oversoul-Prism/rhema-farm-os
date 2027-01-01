import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createShift, listShifts } from "@/lib/services/workforce";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const params = new URL(request.url).searchParams;
  return json(
    await listShifts(actor, {
      divisionId: params.get("divisionId") ?? undefined,
      from: params.get("from") ?? undefined,
      to: params.get("to") ?? undefined,
      status: params.get("status") ?? undefined,
      limit: params.get("limit") ?? undefined
    })
  );
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createShift(actor, await readJson(request)), 201);
});
