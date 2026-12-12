import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createAsset, listAssets } from "@/lib/services/assets";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const params = new URL(request.url).searchParams;
  return json(
    await listAssets(actor, {
      divisionId: params.get("divisionId") ?? undefined,
      ownerType: params.get("ownerType") ?? undefined,
      verificationStatus: params.get("verificationStatus") ?? undefined,
      search: params.get("search") ?? undefined
    })
  );
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createAsset(actor, await readJson(request)), 201);
});
