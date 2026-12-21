import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { route } from "@/lib/http";
import { requireCapability } from "@/lib/session";

// Temporary, read-only production verification. ADMIN capability is checked
// against the current database-backed user record before querying identity.
export const GET = route(async () => {
  await requireCapability("org:manage");

  const [identity] = await prisma.$queryRaw<Array<{ role: string }>>`
    SELECT current_user::text AS role
  `;

  return NextResponse.json(
    {
      databaseRole: identity?.role ?? null,
      checkedAt: new Date().toISOString()
    },
    {
      status: identity?.role ? 200 : 503,
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate, private",
        "Pragma": "no-cache",
        "Vary": "Cookie"
      }
    }
  );
});
