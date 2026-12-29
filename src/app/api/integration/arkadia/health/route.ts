import { handleHealth } from "@/lib/integration/arkadia/handler";
import { arkadiaPlatformBaseUrl } from "@/lib/integration/arkadia/dependencies";

export const dynamic = "force-dynamic";

/** Reports configuration only; performs no outbound request. */
export async function GET() {
  return handleHealth({ baseUrl: arkadiaPlatformBaseUrl() });
}
