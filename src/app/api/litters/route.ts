import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createLitter } from "@/lib/services/animals";

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createLitter(actor, await readJson(request)), 201);
});
