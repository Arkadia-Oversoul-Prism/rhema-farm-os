import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { recordMortality } from "@/lib/services/aquaculture";

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await recordMortality(actor, await readJson(request)), 201);
});
