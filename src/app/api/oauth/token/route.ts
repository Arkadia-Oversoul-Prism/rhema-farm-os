import { ApiError } from "@/lib/errors";
import { ZodError } from "zod";
import { readTextWithLimit } from "@/lib/http";
import { exchangeAuthorizationCode, refreshAccessToken } from "@/lib/services/ai";

export const dynamic = "force-dynamic";

const NO_STORE = {
  "cache-control": "no-store",
  pragma: "no-cache",
  "content-type": "application/json"
};

function oauthError(error: unknown): Response {
  if (error instanceof ApiError) {
    return new Response(
      JSON.stringify({ error: error.status === 413 ? "invalid_request" : "invalid_grant", error_description: error.message }),
      { status: error.status === 413 ? 413 : 400, headers: NO_STORE }
    );
  }
  if (error instanceof ZodError) {
    return new Response(JSON.stringify({ error: "invalid_request", error_description: "Invalid token request." }), {
      status: 400,
      headers: NO_STORE
    });
  }
  console.error("OAuth token error:", error);
  return new Response(JSON.stringify({ error: "server_error", error_description: "The token request failed." }), {
    status: 500,
    headers: NO_STORE
  });
}

export async function POST(request: Request) {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/x-www-form-urlencoded")) {
    return new Response(JSON.stringify({ error: "invalid_request", error_description: "Use form encoding." }), {
      status: 400,
      headers: NO_STORE
    });
  }
  let form: URLSearchParams;
  try {
    form = new URLSearchParams(await readTextWithLimit(request, 64 * 1024));
  } catch (error) {
    return oauthError(error);
  }
  const payload = {
    grant_type: form.get("grant_type") ?? "",
    code: form.get("code") ?? undefined,
    redirect_uri: form.get("redirect_uri") ?? undefined,
    code_verifier: form.get("code_verifier") ?? undefined,
    client_id: form.get("client_id") ?? "",
    refresh_token: form.get("refresh_token") ?? undefined
  };
  try {
    if (payload.grant_type === "authorization_code") {
      return new Response(JSON.stringify(await exchangeAuthorizationCode(payload)), { status: 200, headers: NO_STORE });
    }
    if (payload.grant_type === "refresh_token") {
      return new Response(JSON.stringify(await refreshAccessToken(payload)), { status: 200, headers: NO_STORE });
    }
    return new Response(JSON.stringify({ error: "unsupported_grant_type" }), { status: 400, headers: NO_STORE });
  } catch (error) {
    return oauthError(error);
  }
}
