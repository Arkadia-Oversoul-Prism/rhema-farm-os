/**
 * Failure vocabulary for the Arkadia integration boundary.
 *
 * CONTRACT-02 §8.7 forbids translating unavailable or forbidden into empty
 * success, and §6 requires the interesting states to stay distinguishable even
 * where an external 404 deliberately conceals existence. Every interaction
 * therefore returns either verified data or exactly one of these codes.
 */

/** Failures observed at the platform boundary. */
export type ArkadiaFailureCode =
  | "PLATFORM_NOT_CONFIGURED"
  | "PLATFORM_UNAUTHORIZED"
  | "PLATFORM_FORBIDDEN"
  | "PLATFORM_NOT_FOUND"
  | "PLATFORM_CONFLICT"
  | "PLATFORM_INVALID"
  | "PLATFORM_REJECTED"
  | "PLATFORM_RATE_LIMITED"
  | "PLATFORM_UNAVAILABLE"
  | "PLATFORM_INCOMPATIBLE_VERSION"
  | "PLATFORM_MALFORMED_RESPONSE"
  | "PLATFORM_TIMEOUT"
  | "PLATFORM_UNREACHABLE";

/**
 * Failures decided by this product *after* the platform answered. They are
 * separate codes on purpose: "the platform says you are not a member" and "the
 * platform says you are a member but Farm OS cannot bind you" are different
 * facts and are diagnosed differently.
 */
export type FarmIntegrationCode =
  | "IDENTITY_UNVERIFIED"
  | "IDENTITY_UNMAPPED"
  | "IDENTITY_INACTIVE"
  | "WORKSPACE_BINDING_ABSENT"
  | "WORKSPACE_BINDING_AMBIGUOUS"
  | "PRODUCT_NOT_INSTALLED"
  | "PRODUCT_INSTALLATION_SUSPENDED"
  | "ORGANISATION_UNAVAILABLE";

export type IntegrationFailureCode = ArkadiaFailureCode | FarmIntegrationCode;

export type IntegrationFailure = {
  ok: false;
  code: IntegrationFailureCode;
  /** HTTP status observed at the platform boundary, or null if no response arrived. */
  status: number | null;
  /** Machine code from the platform error envelope, when one was returned. */
  platform_code: string | null;
  /** Correlator echoed by the platform, when present. */
  request_id: string | null;
};

export type IntegrationSuccess<T> = {
  ok: true;
  data: T;
  request_id: string | null;
};

export type IntegrationResult<T> = IntegrationSuccess<T> | IntegrationFailure;

export function platformFailure(
  code: IntegrationFailureCode,
  options: { status?: number | null; platformCode?: string | null; requestId?: string | null } = {}
): IntegrationFailure {
  return {
    ok: false,
    code,
    status: options.status ?? null,
    platform_code: options.platformCode ?? null,
    request_id: options.requestId ?? null
  };
}

/** HTTP status this product returns for a failure at the integration boundary. */
export const INTEGRATION_FAILURE_HTTP_STATUS: Record<IntegrationFailureCode, number> = {
  PLATFORM_NOT_CONFIGURED: 503,
  PLATFORM_UNAUTHORIZED: 401,
  PLATFORM_FORBIDDEN: 403,
  PLATFORM_NOT_FOUND: 404,
  PLATFORM_CONFLICT: 409,
  PLATFORM_INVALID: 422,
  PLATFORM_REJECTED: 502,
  PLATFORM_RATE_LIMITED: 429,
  PLATFORM_UNAVAILABLE: 503,
  PLATFORM_INCOMPATIBLE_VERSION: 502,
  PLATFORM_MALFORMED_RESPONSE: 502,
  PLATFORM_TIMEOUT: 504,
  PLATFORM_UNREACHABLE: 503,
  IDENTITY_UNVERIFIED: 401,
  IDENTITY_UNMAPPED: 403,
  IDENTITY_INACTIVE: 403,
  WORKSPACE_BINDING_ABSENT: 404,
  WORKSPACE_BINDING_AMBIGUOUS: 409,
  PRODUCT_NOT_INSTALLED: 404,
  PRODUCT_INSTALLATION_SUSPENDED: 403,
  ORGANISATION_UNAVAILABLE: 500
};
