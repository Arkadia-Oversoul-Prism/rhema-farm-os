import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { describeConnectionTarget } from "@/lib/db-identity";
import { route } from "@/lib/http";
import { requireCapability } from "@/lib/session";

export const dynamic = "force-dynamic";

type IdentityRow = {
  database: string;
  schema: string;
  role: string;
  serverVersion: string;
  serverAddress: string | null;
  serverPort: number | null;
};

/**
 * Read-only connection identity. ADMIN only; returns no credentials and no
 * connection string, so the deployed Neon branch can be compared safely.
 */
export const GET = route(async () => {
  await requireCapability("user:manage");
  const rows = await prisma.$queryRaw<IdentityRow[]>`
    SELECT current_database()::text AS "database",
           current_schema()::text AS "schema",
           current_user::text AS "role",
           current_setting('server_version')::text AS "serverVersion",
           inet_server_addr()::text AS "serverAddress",
           inet_server_port() AS "serverPort"
  `;
  const identity = rows[0] ?? null;
  const connection = describeConnectionTarget(process.env.DATABASE_URL);
  return NextResponse.json(
    {
      identity,
      connection,
      databaseMatchesUrl:
        identity && connection?.databaseFromUrl ? identity.database === connection.databaseFromUrl : null,
      checkedAt: new Date().toISOString()
    },
    {
      status: identity ? 200 : 503,
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate, private",
        Pragma: "no-cache",
        Vary: "Cookie"
      }
    }
  );
});
