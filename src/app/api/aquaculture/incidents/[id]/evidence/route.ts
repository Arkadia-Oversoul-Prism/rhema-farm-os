import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { recordIncidentEvidence } from "@/lib/services/aquaculture";

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  const form = await request.formData();
  const file = form.get("file");
  return json(await recordIncidentEvidence(actor, id, file instanceof File ? file : null), 201);
});
