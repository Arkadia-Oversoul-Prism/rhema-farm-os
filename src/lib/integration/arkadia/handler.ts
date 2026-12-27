import { NextResponse } from "next/server";
import { ARKADIA_CONTRACT_VERSION, ARKADIA_PRODUCT_ID, UNIVERSAL_ENTITIES } from "./contract";
import { INTEGRATION_FAILURE_HTTP_STATUS } from "./failures";
import { discover, type DiscoveryDependencies } from "./discovery";

const NO_STORE = {
  "Cache-Control": "no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow"
} as const;

/** The Firebase-style token is presented by the caller; this product stores none. */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization") ?? "";
  if (!header.toLowerCase().startsWith("bearer ")) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

/** The caller-selected workspace, if any. Unknown parameters are ignored, not echoed. */
export function requestedWorkspace(request: Request): string | null {
  try {
    const value = new URL(request.url).searchParams.get("workspace_id");
    return value && value.length > 0 ? value.slice(0, 128) : null;
  } catch {
    return null;
  }
}

/**
 * Read-only Arkadia discovery for the calling user.
 *
 * There is no Farm session here on purpose: the caller's platform token
 * authenticates them to Arkadia, Arkadia's verified claims are bound to a Farm
 * account (see `mapping.bindVerifiedSubject`), and Farm authorization is then
 * resolved from Farm tables. The token never confers Farm authority.
 */
export async function handleDiscovery(request: Request, deps: DiscoveryDependencies): Promise<Response> {
  const outcome = await discover(deps, bearerToken(request), {
    requestedWorkspaceId: requestedWorkspace(request)
  });

  if (!outcome.ok) {
    return NextResponse.json(
      {
        error: {
          code: outcome.code,
          message: "Arkadia workspace discovery is unavailable for this caller.",
          request_id: outcome.request_id
        }
      },
      { status: INTEGRATION_FAILURE_HTTP_STATUS[outcome.code], headers: NO_STORE }
    );
  }

  return NextResponse.json({ integration: outcome.data }, { status: 200, headers: NO_STORE });
}

export type HealthConfig = {
  /** Platform origin as configured, or an empty string. Never a credential. */
  baseUrl: string;
};

/** Origin only: a configured base URL may legitimately carry a path, never a user-info part. */
function configuredOrigin(baseUrl: string): string | null {
  if (!baseUrl) return null;
  try {
    const parsed = new URL(baseUrl);
    if (parsed.username || parsed.password) return null;
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return null;
  }
}

/**
 * Operator-visible integration health (CONTRACT-02 §8.10).
 *
 * Reports configuration state only. It performs no outbound request, so reading
 * it can never be mistaken for a reachability proof, and it returns no
 * credential, no token and no caller identity.
 */
export function handleHealth(config: HealthConfig): Response {
  const origin = configuredOrigin(config.baseUrl);
  return NextResponse.json(
    {
      integration: "arkadia-one",
      product_id: ARKADIA_PRODUCT_ID,
      consumed_contract_version: ARKADIA_CONTRACT_VERSION,
      configured: origin !== null,
      platform_origin: origin,
      status: origin !== null ? "CONFIGURED" : "NOT_CONFIGURED",
      mode: "READ_ONLY",
      projected_universal_entities: UNIVERSAL_ENTITIES
    },
    { status: 200, headers: NO_STORE }
  );
}
