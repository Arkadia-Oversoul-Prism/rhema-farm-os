import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { reviewDailyReport } from "@/lib/services/reports";

export const POST = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await reviewDailyReport(actor, id));
});
