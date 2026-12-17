import { json, readJson, route } from "@/lib/http";
import { registerAiClient } from "@/lib/services/ai";

const WINDOW_MS = 60_000;
const LIMIT = 60;
const attempts = new Map<string, { count: number; resetAt: number }>();

function clientKey(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
}

export const POST = route(async (request) => {
  const key = clientKey(request);
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || entry.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + WINDOW_MS });
  } else if (entry.count >= LIMIT) {
    return json({ error: "temporarily_unavailable", error_description: "Too many registration attempts." }, 429);
  } else {
    entry.count += 1;
  }

  const client = await registerAiClient(await readJson(request, 64 * 1024));
  return json(
    {
      client_id: client.client_id,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: client.client_name,
      redirect_uris: client.redirect_uris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: "ai:data:read ai:data:write"
    },
    201
  );
});
