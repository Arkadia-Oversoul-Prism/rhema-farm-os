import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { decideCertificate } from "@/lib/services/canine";

export const POST = route(async (request, context) => {
  const { id, certificateId } = await context.params;
  const actor = await requireActor();
  return json(await decideCertificate(actor, id, certificateId, await readJson(request)));
});
