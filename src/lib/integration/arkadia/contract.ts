/**
 * Frozen boundaries for the Arkadia One product-integration contract, as consumed
 * by Rhema Farm OS.
 *
 * Source of truth: `Arkadia-Oversoul-Prism/Arkadia`,
 * `docs/architecture/ARKADIA-PRODUCT-INTEGRATION-CONTRACTS-02.md` §4 (authentication),
 * §5.1/§5.2 (identity and workspace discovery) and §5.4 (installation discovery).
 *
 * This module carries no authority. It names values both sides agreed to, and the
 * universal vocabulary this product maps its own domain records into.
 */

/** The identifier Arkadia stores for this product in its catalogue. */
export const ARKADIA_PRODUCT_ID = "rhema-farm-os";

/** Major version in the route. A mismatch is a hard failure, never a degraded success. */
export const ARKADIA_CONTRACT_VERSION = "1";

/** Versioned platform namespace served by the Arkadia application. */
export const ARKADIA_PLATFORM_PATH = "/api/platform/v1";

export const ARKADIA_CONTRACT_VERSION_HEADER = "X-Arkadia-Contract-Version";
export const ARKADIA_REQUEST_ID_HEADER = "X-Request-Id";

/** Discovery fans out one installation read per workspace; the fan-out is bounded. */
export const ARKADIA_MAX_WORKSPACES = 25;

export const ARKADIA_REQUEST_TIMEOUT_MS = 4_000;

/** A discovery payload is small. Anything larger is not a response we understand. */
export const ARKADIA_MAX_RESPONSE_BYTES = 256 * 1024;

/** Bounds on the read-only domain snapshot. An adapter must not stream a table. */
export const FARM_DISCOVERY_LIMITS = {
  divisions: 50,
  productions: 25,
  tasks: 50,
  assets: 25,
  events: 25,
  deliverables: 25,
  approvals: 25
} as const;

export const ARKADIA_INSTALLATION_STATES = ["ENABLED", "SUSPENDED", "REVOKED"] as const;

export type ArkadiaInstallationState = (typeof ARKADIA_INSTALLATION_STATES)[number];

/**
 * CONTRACT-02 §6: the platform serves exactly one failure body,
 * `{"error": {"code", "message", "request_id"}}`. The client walks this path
 * instead of restating the shape, and the path is declared here so the adapter's
 * conformance manifest is derived from this module rather than typed beside it.
 */
export const ARKADIA_ERROR_ENVELOPE_PATH = ["error", "code"] as const;

/** CONTRACT-02 §6: the correlation id the platform echoes for support. */
export const ARKADIA_ERROR_REQUEST_ID_PATH = ["error", "request_id"] as const;

/**
 * The universal entity vocabulary (directive §D1). Farm OS projects its own
 * records into these names rather than inventing a parallel vocabulary; the
 * product stays authoritative for the record, the platform for the vocabulary.
 */
export const UNIVERSAL_ENTITIES = [
  "Organisation",
  "Workspace",
  "Person",
  "Project",
  "Task",
  "Asset",
  "Resource",
  "Production",
  "Approval",
  "Event",
  "Deliverable"
] as const;

export type UniversalEntity = (typeof UNIVERSAL_ENTITIES)[number];

/**
 * Provenance classes the directive requires to stay distinguishable (§D3).
 * A record is never reclassified on the way out of this product.
 */
export const PROVENANCE_CLASSES = [
  "PRIMARY_SOURCE",
  "NORMALIZED",
  "PHOTOGRAPHIC_EVIDENCE",
  "DERIVED",
  "RECONSTRUCTED",
  "HUMAN_CONFIRMED",
  "UNKNOWN"
] as const;

export type ProvenanceClass = (typeof PROVENANCE_CLASSES)[number];

/**
 * Farm role -> universal role. The universal vocabulary is the platform's
 * (OWNER/ADMIN/MEMBER/GUEST); the mapping is this product's declaration and is
 * deliberately non-granting: a universal role never confers a Farm capability,
 * because Farm capabilities are resolved from Farm tables.
 */
export const FARM_ROLE_TO_UNIVERSAL_ROLE = {
  ADMIN: "ADMIN",
  EXECUTIVE: "MEMBER",
  OPERATIONS_MANAGER: "MEMBER",
  MARKETING: "MEMBER"
} as const;

export type UniversalRole = (typeof FARM_ROLE_TO_UNIVERSAL_ROLE)[keyof typeof FARM_ROLE_TO_UNIVERSAL_ROLE];
