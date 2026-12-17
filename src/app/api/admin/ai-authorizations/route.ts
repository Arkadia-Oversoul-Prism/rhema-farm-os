import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { grantAiAuthorization, listAiAuthorizations } from "@/lib/services/ai";

export const dynamic = "force-dynamic";

export const GET = route(async () => {
  const actor = await requireActor();
  return json(await listAiAuthorizations(actor));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await grantAiAuthorization(actor, await readJson(request)), 201);
});
