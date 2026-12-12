import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createAgreement } from "@/lib/services/assets";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  const body = (await readJson(request)) as Record<string, unknown>;
  return json(await createAgreement(actor, { ...body, assetId: id }), 201);
});
