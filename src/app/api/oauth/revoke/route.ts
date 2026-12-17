import { readTextWithLimit } from "@/lib/http";
import { revokeAccessToken, revokeRefreshToken } from "@/lib/services/ai";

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
  let form: URLSearchParams;
  try {
    form = new URLSearchParams(await readTextWithLimit(request, 64 * 1024));
  } catch {
    return new Response(JSON.stringify({ error: "invalid_request" }), { status: 413, headers: NO_STORE });
  }
  const hint = form.get("token_type_hint");
  if (hint && !["access_token", "refresh_token"].includes(hint)) {
    return new Response(JSON.stringify({ error: "unsupported_token_type" }), { status: 400, headers: NO_STORE });
  }
  const token = form.get("token");
  if (!token) {
    return new Response(JSON.stringify({ error: "invalid_request" }), { status: 400, headers: NO_STORE });
  }
  const clientId = form.get("client_id") ?? undefined;
  let handled = false;
  if (hint !== "refresh_token") {
    handled = (await revokeAccessToken(token, clientId)).revoked;
  }
  if (!handled && hint !== "access_token") {
    handled = (await revokeRefreshToken(token, clientId)).revoked;
  }
  // RFC 7009: an unknown token is not an error.
  return new Response(JSON.stringify({}), { status: 200, headers: NO_STORE });
}
