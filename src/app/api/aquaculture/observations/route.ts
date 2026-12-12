import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { recordObservation } from "@/lib/services/aquaculture";

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await recordObservation(actor, await readJson(request)), 201);
});
