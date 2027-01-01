import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { assignShift, listAssignments } from "@/lib/services/workforce";

export const GET = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await listAssignments(actor, id));
});

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await assignShift(actor, id, await readJson(request)), 201);
});
