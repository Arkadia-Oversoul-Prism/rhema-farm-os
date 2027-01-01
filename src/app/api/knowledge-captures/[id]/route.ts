import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { getKnowledgeCapture } from "@/lib/services/ai-capture";

export const dynamic = "force-dynamic";

export const GET = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await getKnowledgeCapture(actor, id));
});
