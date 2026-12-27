import { handleDiscovery } from "@/lib/integration/arkadia/handler";
import { integrationDependencies } from "@/lib/integration/arkadia/dependencies";

export const dynamic = "force-dynamic";

/** Read-only. A write verb is deliberately not exported by this route. */
export async function GET(request: Request) {
  return handleDiscovery(request, integrationDependencies());
}
