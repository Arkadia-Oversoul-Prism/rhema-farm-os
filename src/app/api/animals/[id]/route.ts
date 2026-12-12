import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { getAnimal, updateAnimal } from "@/lib/services/animals";

export const GET = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await getAnimal(actor, id));
});

export const PATCH = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await updateAnimal(actor, id, await readJson(request)));
});
