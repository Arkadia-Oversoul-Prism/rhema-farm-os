import { z } from "zod";

/**
 * Canine operational records (directive domain 5). Everything in this module is a pure
 * decision, so each rule can be exercised without a database.
 */

export const CERTIFICATE_KINDS = ["PEDIGREE", "REGISTRATION", "HEALTH", "VACCINATION", "TRAINING"] as const;
export const EVIDENCE_KINDS = ["NONE", "DOCUMENT", "PHOTOGRAPH"] as const;
export const DECISIONS = ["VERIFY", "REJECT"] as const;

export type CertificateKind = (typeof CERTIFICATE_KINDS)[number];
export type CertificateEvidence = (typeof EVIDENCE_KINDS)[number];
export type Decision = (typeof DECISIONS)[number];

/**
 * Kinds whose whole value is that an external registry can confirm them. For these a
 * reference is the difference between a claim and a verifiable claim, so verification
 * requires the document, not merely the name of the issuer.
 */
export const DOCUMENTED_KINDS: CertificateKind[] = ["PEDIGREE", "REGISTRATION"];

export const TERMINAL_STATUSES = ["VERIFIED", "REJECTED"] as const;
export type CertificateState = "PENDING" | "VERIFIED" | "REJECTED" | "EXPIRED";

const optionalText = (max: number) => z.string().trim().max(max).optional();

/**
 * `strict()`: `status`, `verifiedById`, `verifiedAt`, `rejectionReason` and `recordedById`
 * are server-owned. A caller that supplies them is rejected rather than ignored, so a
 * certificate cannot be created already verified.
 */
export const certificateInput = z
  .object({
    kind: z.enum(CERTIFICATE_KINDS),
    issuer: z.string().trim().min(1).max(120),
    reference: optionalText(80),
    issuedAt: z.string().min(1),
    expiresAt: z.string().optional(),
    evidence: z.enum(EVIDENCE_KINDS).optional(),
    notes: optionalText(500)
  })
  .strict();

export const decisionInput = z
  .object({
    decision: z.enum(DECISIONS),
    reason: optionalText(200)
  })
  .strict();

export class CanineRuleError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "CanineRuleError";
    this.code = code;
  }
}

/**
 * A certificate cannot be issued in the future. Accepting one would let a verification
 * rest on a document whose issue date has not happened yet.
 */
export function assertIssuedNotInFuture(issuedAt: Date, now: Date): void {
  if (issuedAt.getTime() > now.getTime()) {
    throw new CanineRuleError("ISSUED_IN_FUTURE", "A certificate cannot be issued after today.");
  }
}

/** An expiry at or before the issue date describes a document that was never current. */
export function assertExpiryAfterIssue(issuedAt: Date, expiresAt: Date | null): void {
  if (expiresAt && expiresAt.getTime() <= issuedAt.getTime()) {
    throw new CanineRuleError("EXPIRY_NOT_AFTER_ISSUE", "A certificate must expire after the date it was issued.");
  }
}

/**
 * An expired certificate is not verified by anyone today. It is a real record of a real
 * document, so it is not deleted either: recording it stays possible, verifying it does not.
 */
export function assertNotExpired(expiresAt: Date | null, now: Date): void {
  if (expiresAt && expiresAt.getTime() <= now.getTime()) {
    throw new CanineRuleError(
      "CERTIFICATE_EXPIRED",
      `This certificate expired on ${expiresAt.toISOString().slice(0, 10)}; record the renewal and verify that instead.`
    );
  }
}

/**
 * A registry claim with no document reference cannot be verified: the issuer's name alone
 * is not evidence that the issuer said it. Other kinds keep working without a reference,
 * because a vaccination or training record can rest on the event itself.
 */
export function assertDocumentedClaim(
  kind: CertificateKind,
  evidence: CertificateEvidence,
  reference: string | null | undefined
): void {
  if (!DOCUMENTED_KINDS.includes(kind)) return;
  if (evidence !== "DOCUMENT") {
    throw new CanineRuleError(
      "DOCUMENT_REQUIRED",
      `A ${kind.toLowerCase()} claim can only be verified against the document itself, not ${evidence.toLowerCase()} evidence.`
    );
  }
  if (!reference || reference.trim() === "") {
    throw new CanineRuleError(
      "REFERENCE_REQUIRED",
      `A ${kind.toLowerCase()} claim needs the registry's own reference before it can be verified.`
    );
  }
}

/**
 * The person who recorded a claim does not decide it. Same rule the procurement approval
 * and the harvest decision use: one actor must not both assert and authorise.
 */
export function assertSeparateVerifier(recordedById: string, verifierId: string): void {
  if (recordedById === verifierId) {
    throw new CanineRuleError(
      "SELF_VERIFICATION",
      "The person who recorded this certificate cannot verify or reject it."
    );
  }
}

/**
 * Only a `PENDING` claim can be decided. `VERIFIED` is settled, and `REJECTED` is
 * deliberately terminal: verifying it later would void a refusal that has already been
 * recorded, so a re-claim is a new row rather than a reversal of this one.
 */
export function assertDecidable(status: string): void {
  if (status !== "PENDING") {
    throw new CanineRuleError(
      "ALREADY_DECIDED",
      `This certificate was already ${status.toLowerCase()}; a new claim is a new record, not a reversal of this one.`
    );
  }
}

/** A rejection must say why. An approval may, and does not have to. */
export function assertDecisionReason(decision: Decision, reason: string | undefined): void {
  if (decision === "REJECT" && (!reason || reason.trim().length < 3)) {
    throw new CanineRuleError("REASON_REQUIRED", "A rejected certificate must record why it was rejected.");
  }
}

/**
 * The state a reader sees. Expiry is derived from the clock rather than stored, so a row
 * does not silently claim to be current because nobody wrote to it.
 */
export function deriveState(
  status: string,
  expiresAt: Date | null,
  now: Date
): CertificateState {
  if (status === "REJECTED") return "REJECTED";
  if (status === "VERIFIED") {
    return expiresAt && expiresAt.getTime() <= now.getTime() ? "EXPIRED" : "VERIFIED";
  }
  return "PENDING";
}
