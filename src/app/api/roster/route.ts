import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { readRoster } from "@/lib/services/workforce";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const params = new URL(request.url).searchParams;
  return json(
    await readRoster(actor, {
      divisionId: params.get("divisionId") ?? undefined,
      from: params.get("from") ?? undefined,
      to: params.get("to") ?? undefined
    })
  );
});
