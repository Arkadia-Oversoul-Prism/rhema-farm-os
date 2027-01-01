import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { assignResponsibility, listResponsibilities } from "@/lib/services/workforce";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const params = new URL(request.url).searchParams;
  return json(
    await listResponsibilities(actor, {
      userId: params.get("userId") ?? undefined,
      divisionId: params.get("divisionId") ?? undefined
    })
  );
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await assignResponsibility(actor, await readJson(request)), 201);
});
