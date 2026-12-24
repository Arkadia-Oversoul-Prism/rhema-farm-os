import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { listHistoricalReconstructionRecords } from "@/lib/services/historical-import";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const params = new URL(request.url).searchParams;
  const dataset = params.get("dataset") ?? undefined;
  const limit = Number(params.get("limit") ?? "25");
  return json(
    await listHistoricalReconstructionRecords(actor, {
      dataset,
      limit: Number.isFinite(limit) ? limit : 25
    })
  );
});
