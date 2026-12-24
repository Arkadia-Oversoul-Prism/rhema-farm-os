import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { getArchiveRecord } from "@/lib/services/historical-import";

export const GET = route(async (_request, context) => {
  const actor = await requireActor();
  const { id } = await context.params;
  return json(await getArchiveRecord(actor, id));
});
