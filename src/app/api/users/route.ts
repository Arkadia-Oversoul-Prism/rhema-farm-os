import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createUser, listUsers } from "@/lib/services/organisation";

export const GET = route(async () => {
  const actor = await requireActor();
  return json(await listUsers(actor));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createUser(actor, await readJson(request)), 201);
});
