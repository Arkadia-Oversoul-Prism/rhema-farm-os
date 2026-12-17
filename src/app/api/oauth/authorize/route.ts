import { ApiError } from "@/lib/errors";
import { json, readJson, route } from "@/lib/http";
import { requireActor } from "@/lib/session";
import { publicBaseUrl } from "@/lib/ai/config";
import { approveAiGrant, getAiClient } from "@/lib/services/ai";

export const dynamic = "force-dynamic";

/**
 * Session-authenticated consent endpoint. Browser clients use /oauth/authorize;
 * this JSON form supports native clients and automated acceptance tests.
 */
export const POST = route(async (request) => {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(publicBaseUrl()).origin) {
    throw new ApiError(403, "Cross-origin consent requests are not accepted.");
  }
  const actor = await requireActor();
  const body = (await readJson(request, 64 * 1024)) as Record<string, unknown>;
  const clientId = String(body.client_id ?? "");
  const redirectUri = String(body.redirect_uri ?? "");
  const codeChallenge = String(body.code_challenge ?? "");
  const scope = String(body.scope ?? "ai:data:read");
  const state = typeof body.state === "string" ? body.state : "";
  const decision = typeof body.decision === "string" ? body.decision : "approve";

  const client = await getAiClient(clientId);
  if (!client.redirectUris.includes(redirectUri)) {
    throw new ApiError(400, "The redirect URI is not registered for this client.");
  }
  const target = new URL(redirectUri);
  if (state) target.searchParams.set("state", state);

  if (decision !== "approve") {
    target.searchParams.set("error", "access_denied");
    return json({ redirectTo: target.toString(), denied: true });
  }

  const result = await approveAiGrant({
    userId: actor.id,
    clientId,
    redirectUri,
    requestedScopes: scope.split(/\s+/).filter(Boolean),
    codeChallenge
  });
  target.searchParams.set("code", result.code);
  target.searchParams.set("scope", result.scopes.join(" "));
  return json({
    code: result.code,
    scopes: result.scopes,
    writeAllowed: result.writeAllowed,
    redirectTo: target.toString()
  });
});
