import { ApiError } from "@/lib/errors";
import { json, readBodyWithLimit, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { assertAiWrite, resolveAiPrincipal } from "@/lib/ai/auth";
import { maxImportBytes, sourceLabel } from "@/lib/ai/config";
import { stageImportBatch } from "@/lib/services/imports";

export const dynamic = "force-dynamic";

const MULTIPART_OVERHEAD_BYTES = 2 * 1024 * 1024;

export const POST = route(async (request) => {
  const bearer = request.headers.get("authorization");
  let actor;
  let orgId: string | undefined;
  let source = "web";
  let client: { id: string; name: string; trusted: boolean } | null = null;
  if (bearer) {
    const principal = await resolveAiPrincipal(request);
    await assertAiWrite(principal);
    actor = principal.actor;
    orgId = principal.orgId;
    source = sourceLabel(principal.client.id);
    client = principal.client;
  } else {
    actor = await requireActor();
  }

  const limit = maxImportBytes();
  const body = await readBodyWithLimit(request, limit + MULTIPART_OVERHEAD_BYTES);
  let form: FormData;
  try {
    form = await new Response(new Uint8Array(body), {
      headers: { "content-type": request.headers.get("content-type") ?? "" }
    }).formData();
  } catch {
    const declared = Number(request.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > limit) {
      throw new ApiError(413, "The workbook is larger than the allowed size.");
    }
    throw new ApiError(400, "The multipart upload could not be parsed.");
  }
  const file = form.get("file");
  if (!(file instanceof File)) throw new ApiError(400, "Attach an .xlsx workbook.");
  if (!/\.xlsx$/i.test(file.name)) throw new ApiError(400, "Only .xlsx workbooks are accepted.");
  if (file.size === 0) throw new ApiError(400, "The workbook is empty.");
  if (file.size > limit) throw new ApiError(413, "The workbook is larger than the allowed size.");

  const entity = form.get("entity");
  const idempotencyKey = form.get("idempotencyKey");
  const divisionId = form.get("divisionId");
  if (typeof entity !== "string" || !entity) throw new ApiError(400, "entity is required.");
  if (typeof idempotencyKey !== "string" || idempotencyKey.length < 8) {
    throw new ApiError(400, "An idempotencyKey of at least 8 characters is required.");
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  const result = await stageImportBatch(
    actor,
    buffer,
    {
      entity,
      filename: file.name,
      idempotencyKey,
      divisionId: typeof divisionId === "string" && divisionId ? divisionId : undefined
    },
    orgId,
    source,
    client
  );

  return json(
    {
      batchId: result.batch.id,
      status: result.batch.status,
      entity: result.batch.entityName,
      filename: result.batch.originalFilename,
      fileHash: result.batch.fileHash,
      fileSize: result.batch.fileSize,
      replay: result.replay
    },
    201
  );
});
