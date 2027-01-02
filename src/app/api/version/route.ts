import { NextResponse } from "next/server";

import { resolveRevisionIdentity } from "@/lib/integration/arkadia/revision";
import { buildVersionReport } from "@/lib/integration/arkadia/version-report";

export const dynamic = "force-dynamic";

const NO_STORE = {
  "Cache-Control": "no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow"
} as const;

/**
 * Read-only build/revision identity for this running deployment.
 *
 * Without this probe a Farm OS deployment can only be *assumed* to run some
 * revision: `/api/health` reports liveness and database reachability, never which
 * commit is serving. Any claim that a deployed product matches a source revision
 * is therefore unprovable, which is what keeps the programme's integration gate
 * (G6) and commissioning gate (G10) open for this product.
 *
 * Deliberate properties:
 *
 * - It reads no database. Revision identity must remain answerable while the
 *   application is degraded; a probe that fails when Postgres is down cannot
 *   distinguish "wrong revision" from "database down".
 * - It always answers `200`. An absent revision is a valid *report*, not a server
 *   error, and a non-200 would make an observability query look like an outage.
 * - It reads an allowlisted set of revision variables only (see `revision.ts`), so
 *   it cannot leak a credential or arbitrary configuration.
 */
export async function GET() {
  const identity = resolveRevisionIdentity((name) => process.env[name]);

  return NextResponse.json(buildVersionReport(identity), { status: 200, headers: NO_STORE });
}
