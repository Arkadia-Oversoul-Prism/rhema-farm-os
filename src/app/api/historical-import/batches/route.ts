import { json, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import {
  listHistoricalImportBatches,
  previewHistoricalImport,
  sourceFilesFromFormData
} from "@/lib/services/historical-import";

export const GET = route(async () => {
  const actor = await requireActor();
  return json(await listHistoricalImportBatches(actor));
});

export const POST = route(async (request) => {
  const actor = await requireActor();
  const form = await request.formData();
  const files = await sourceFilesFromFormData(form);
  const packageName = String(form.get("packageName") ?? "Recon.zip");
  const result = await previewHistoricalImport(actor, { packageName, files });
  return json(result, result.reused ? 200 : 201);
});
