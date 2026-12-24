import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { approveHistoricalImport } from "@/lib/services/historical-import";

export const POST = route(async (_request, context) => {
  const actor = await requireActor();
  const { id } = await context.params;
  return json(await approveHistoricalImport(actor, id));
});
