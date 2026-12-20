import { prisma } from "@/lib/db";
import { json, route } from "@/lib/http";
import { requireCapability } from "@/lib/session";

export const dynamic = "force-dynamic";

// Temporary production identity diagnostic. Remove after the runtime role is recorded.
export const GET = route(async () => {
  await requireCapability("user:manage");
  const rows = await prisma.$queryRaw<Array<{ current_user: string }>>`SELECT current_user`;
  return json({
    role: rows[0]?.current_user ?? null,
    checkedAt: new Date().toISOString()
  });
});
