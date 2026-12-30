import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { reviewSuggestion } from "@/lib/services/ai-capture";

export const dynamic = "force-dynamic";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await reviewSuggestion(actor, id, await readJson(request)));
});
