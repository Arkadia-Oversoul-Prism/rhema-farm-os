import { route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { getMedia } from "@/lib/services/media";

export const GET = route(async (_request, context) => {
  const { id } = await context.params;
  const actor = await requireActor();
  const { media, buffer } = await getMedia(actor, id);
  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": media.mimeType,
      "Content-Disposition": `inline; filename="${encodeURIComponent(media.filename)}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff"
    }
  });
});
