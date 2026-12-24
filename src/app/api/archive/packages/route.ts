import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { listArchivePackages } from "@/lib/services/historical-import";

export const GET = route(async () => {
  const actor = await requireActor();
  return json(await listArchivePackages(actor));
});
