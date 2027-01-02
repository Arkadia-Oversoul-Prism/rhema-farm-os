/**
 * The `arkadia.product.version/v1` report body, as a pure function of a resolved
 * revision identity.
 *
 * Keeping the body separate from the route means the payload every deployment is
 * judged by can be exercised without a Next.js runtime, and the route stays a
 * thin transport shell. The product identifier is read from the frozen integration
 * contract rather than restated, so the probe cannot claim a product id the
 * platform catalogue does not key on.
 */
import { ARKADIA_PRODUCT_ID } from "./contract";
import type { RevisionIdentity } from "./revision";

/** Versioned schema of this report. A consumer that does not recognise it must not guess. */
export const VERSION_SCHEMA = "arkadia.product.version/v1";

/**
 * Stated in the payload, not only in documentation: a revision is necessary
 * evidence of source-to-runtime consistency and nothing more. A machine reading
 * this probe must not be able to mistake it for acceptance.
 */
export const VERIFICATION_NOTE =
  "Revision metadata is necessary evidence of source-to-runtime consistency; it is not proof of correct application behaviour and is not deployment acceptance.";

export type VersionReport = {
  schema: string;
  service: string;
  product_id: string;
  read_only: true;
  source_revision: string;
  revision_source: string | null;
  revision_conflict: boolean;
  revision_sources: RevisionIdentity["revision_sources"];
  metadata_present: boolean;
  verification_note: string;
};

export function buildVersionReport(identity: RevisionIdentity): VersionReport {
  return {
    schema: VERSION_SCHEMA,
    service: "rhema-farm-os",
    product_id: ARKADIA_PRODUCT_ID,
    read_only: true,
    source_revision: identity.source_revision,
    revision_source: identity.revision_source,
    revision_conflict: identity.revision_conflict,
    revision_sources: identity.revision_sources,
    metadata_present: identity.metadata_present,
    verification_note: VERIFICATION_NOTE
  };
}
