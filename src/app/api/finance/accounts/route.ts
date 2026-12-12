import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { listAccounts } from "@/lib/services/finance";

export const GET = route(async () => {
  const actor = await requireActor();
  return json(await listAccounts(actor));
});
