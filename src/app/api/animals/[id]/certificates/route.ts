import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { listCertificates, recordCertificate } from "@/lib/services/canine";

export const GET = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  const kind = new URL(request.url).searchParams.get("kind") ?? undefined;
  return json(await listCertificates(actor, id, kind));
});

export const POST = route(async (request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  return json(await recordCertificate(actor, id, await readJson(request)), 201);
});
