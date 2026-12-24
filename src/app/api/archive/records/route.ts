import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { listArchiveRecords } from "@/lib/services/historical-import";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const params = new URL(request.url).searchParams;
  return json(
    await listArchiveRecords(actor, {
      batchId: params.get("batchId") ?? undefined,
      dataset: params.get("dataset") ?? undefined,
      classification: params.get("classification") ?? undefined,
      sourceClass: params.get("sourceClass") ?? undefined,
      hatch: params.get("hatch") ?? undefined,
      q: params.get("q") ?? undefined,
      limit: Number(params.get("limit") ?? "50"),
      offset: Number(params.get("offset") ?? "0")
    })
  );
});
