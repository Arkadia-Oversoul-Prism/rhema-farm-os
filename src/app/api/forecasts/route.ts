import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { generateForecast, listForecasts } from "@/lib/services/forecasting";

export const GET = route(async (request) => {
  const actor = await requireActor();
  const params = new URL(request.url).searchParams;
  return json(
    await listForecasts(actor, {
      divisionId: params.get("divisionId") ?? undefined,
      metric: params.get("metric") ?? undefined,
      limit: params.get("limit") ?? undefined
    })
  );
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  return json(await generateForecast(actor, await readJson(request)), 201);
});
