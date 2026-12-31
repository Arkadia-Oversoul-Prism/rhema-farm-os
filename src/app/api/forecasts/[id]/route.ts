import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { readForecast } from "@/lib/services/forecasting";

export const GET = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await readForecast(actor, id));
});
