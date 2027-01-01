import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { listMovements, recordMovement } from "@/lib/services/inventory";

export const dynamic = "force-dynamic";

export const GET = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await listMovements(actor, id));
});

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await recordMovement(actor, id, await readJson(request)), 201);
});
