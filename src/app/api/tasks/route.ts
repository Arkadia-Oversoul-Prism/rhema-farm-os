import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createTask, listTasks } from "@/lib/services/reports";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const divisionId = new URL(request.url).searchParams.get("divisionId") ?? undefined;
  return json(await listTasks(actor, divisionId));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createTask(actor, await readJson(request)), 201);
});
