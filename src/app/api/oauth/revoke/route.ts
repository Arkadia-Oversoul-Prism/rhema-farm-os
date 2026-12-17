import { revokeRefreshToken } from "@/lib/services/ai";

export const dynamic = "force-dynamic";

const NO_STORE = {
  "cache-control": "no-store",
  pragma: "no-cache",
  "content-type": "application/json"
};

export async function POST(request: Request) {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/x-www-form-urlencoded")) {
    return new Response(JSON.stringify({ error: "invalid_request" }), { status: 400, headers: NO_STORE });
  }
  const form = new URLSearchParams(await request.text());
  const token = form.get("token");
  if (token) {
    await revokeRefreshToken(token, form.get("client_id") ?? undefined).catch(() => undefined);
  }
  // RFC 7009: an unknown token is not an error.
  return new Response(JSON.stringify({}), { status: 200, headers: NO_STORE });
}
