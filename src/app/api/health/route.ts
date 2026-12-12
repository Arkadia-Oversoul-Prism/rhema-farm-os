import { prisma } from "@/lib/db";
import { json } from "@/lib/http";

export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return json({ status: "ok", service: "rhema-farm-os", time: new Date().toISOString() });
  } catch {
    return json({ status: "degraded" }, 503);
  }
}
