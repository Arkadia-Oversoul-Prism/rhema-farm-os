import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createAnimal, listAnimals } from "@/lib/services/animals";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const params = new URL(request.url).searchParams;
  return json(
    await listAnimals(actor, {
      divisionId: params.get("divisionId") ?? undefined,
      species: params.get("species") ?? undefined,
      status: params.get("status") ?? undefined,
      search: params.get("search") ?? undefined,
      forSale: params.get("forSale") ?? undefined,
      limit: params.get("limit") ?? undefined
    })
  );
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createAnimal(actor, await readJson(request)), 201);
});
