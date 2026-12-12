import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { grantDivisionAccess } from "@/lib/services/organisation";

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await grantDivisionAccess(actor, await readJson(request)), 201);
});
