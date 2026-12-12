import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createTransaction, listTransactions } from "@/lib/services/finance";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const params = new URL(request.url).searchParams;
  return json(
    await listTransactions(actor, {
      divisionId: params.get("divisionId") ?? undefined,
      type: params.get("type") ?? undefined,
      from: params.get("from") ?? undefined,
      to: params.get("to") ?? undefined,
      reviewStatus: params.get("reviewStatus") ?? undefined,
      limit: params.get("limit") ?? undefined
    })
  );
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await createTransaction(actor, await readJson(request)), 201);
});
