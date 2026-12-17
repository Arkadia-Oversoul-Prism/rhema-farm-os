import { AI_SCOPES, issuer, mcpResourceUrl, publicBaseUrl } from "@/lib/ai/config";

export const dynamic = "force-dynamic";

function metadata() {
  const base = publicBaseUrl();
  return {
    issuer: issuer(),
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/api/oauth/token`,
    registration_endpoint: `${base}/api/oauth/register`,
    revocation_endpoint: `${base}/api/oauth/revoke`,
    scopes_supported: [...AI_SCOPES],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    service_documentation: `${base}/docs/ai-connections.md`
  };
}

function protectedResource() {
  const base = publicBaseUrl();
  return {
    resource: mcpResourceUrl(),
    authorization_servers: [issuer()],
    scopes_supported: [...AI_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Rhema Farm OS governed data access",
    resource_documentation: `${base}/docs/ai-connections.md`
  };
}

export async function GET(_request: Request, context: { params: Promise<{ path?: string[] }> }) {
  const { path } = await context.params;
  const name = (path ?? []).join("/");
  let body: unknown;
  if (name === "oauth-authorization-server") body = metadata();
  else if (name === "oauth-protected-resource" || name === "oauth-protected-resource/api/mcp") body = protectedResource();
  else {
    return Response.json({ error: "not_found" }, { status: 404 });
  }
  return Response.json(body, {
    headers: {
      "cache-control": "public, max-age=300",
      "content-type": "application/json"
    }
  });
}
