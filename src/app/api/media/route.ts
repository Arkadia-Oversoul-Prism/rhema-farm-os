import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { createMedia } from "@/lib/services/media";

export const POST = route(async (request) => {
  const actor = await requireActor();
  const form = await request.formData();
  const file = form.get("file");
  const divisionId = form.get("divisionId");
  return json(
    await createMedia(actor, file instanceof File ? file : null, typeof divisionId === "string" && divisionId ? divisionId : null),
    201
  );
});
