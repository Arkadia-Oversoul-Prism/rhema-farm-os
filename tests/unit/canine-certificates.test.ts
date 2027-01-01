import { test } from "node:test";
import assert from "node:assert/strict";
import { ZodError } from "zod";
import {
  CanineRuleError,
  assertDecidable,
  assertDecisionReason,
  assertDocumentedClaim,
  assertExpiryAfterIssue,
  assertIssuedNotInFuture,
  assertNotExpired,
  assertSeparateVerifier,
  certificateInput,
  decisionInput,
  deriveState
} from "../../src/lib/canine-validation";

const NOW = new Date("2027-01-02T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function rejects(fn: () => void, code: string) {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof CanineRuleError, `expected CanineRuleError, received ${String(error)}`);
    assert.equal(error.code, code);
    return true;
  });
}

function accepts(fn: () => void) {
  assert.doesNotThrow(fn);
}

// ---- provenance of the document -------------------------------------------------------

test("a registry claim cannot be verified without the document itself", () => {
  rejects(() => assertDocumentedClaim("PEDIGREE", "NONE", "KC-1234"), "DOCUMENT_REQUIRED");
  rejects(() => assertDocumentedClaim("REGISTRATION", "PHOTOGRAPH", "KC-1234"), "DOCUMENT_REQUIRED");
});

test("a registry claim with a document still needs the registry's own reference", () => {
  rejects(() => assertDocumentedClaim("PEDIGREE", "DOCUMENT", null), "REFERENCE_REQUIRED");
  rejects(() => assertDocumentedClaim("PEDIGREE", "DOCUMENT", "   "), "REFERENCE_REQUIRED");
});

test("a documented, referenced registry claim is verifiable", () => {
  accepts(() => assertDocumentedClaim("PEDIGREE", "DOCUMENT", "KC-1234"));
  accepts(() => assertDocumentedClaim("REGISTRATION", "DOCUMENT", "ANKC-99"));
});

test("an event-backed kind does not require a document, so the rule is not merely strict", () => {
  // The negative-control leg: the same missing evidence that refuses a pedigree must not
  // refuse a vaccination, or the rule would be a blanket refusal rather than a distinction.
  accepts(() => assertDocumentedClaim("VACCINATION", "NONE", null));
  accepts(() => assertDocumentedClaim("TRAINING", "NONE", null));
  accepts(() => assertDocumentedClaim("HEALTH", "PHOTOGRAPH", null));
});

// ---- the claim vs the confirmation ---------------------------------------------------

test("only a pending claim can be decided", () => {
  accepts(() => assertDecidable("PENDING"));
  rejects(() => assertDecidable("VERIFIED"), "ALREADY_DECIDED");
  rejects(() => assertDecidable("REJECTED"), "ALREADY_DECIDED");
});

test("a rejection is terminal, so re-claiming is a new record rather than a reversal", () => {
  // The same actor, a different moment: still refused, because the status is the rule.
  rejects(() => assertDecidable("REJECTED"), "ALREADY_DECIDED");
});

test("the recorder of a claim cannot decide it", () => {
  rejects(() => assertSeparateVerifier("user-1", "user-1"), "SELF_VERIFICATION");
  accepts(() => assertSeparateVerifier("user-1", "user-2"));
});

test("a rejection must say why; an approval need not", () => {
  rejects(() => assertDecisionReason("REJECT", undefined), "REASON_REQUIRED");
  rejects(() => assertDecisionReason("REJECT", "  "), "REASON_REQUIRED");
  accepts(() => assertDecisionReason("REJECT", "certificate number does not match the registry"));
  accepts(() => assertDecisionReason("VERIFY", undefined));
});

// ---- dates and expiry ----------------------------------------------------------------

test("a certificate cannot be issued in the future", () => {
  rejects(() => assertIssuedNotInFuture(new Date(NOW.getTime() + DAY), NOW), "ISSUED_IN_FUTURE");
  accepts(() => assertIssuedNotInFuture(NOW, NOW));
  accepts(() => assertIssuedNotInFuture(new Date(NOW.getTime() - DAY), NOW));
});

test("an expiry must be after the issue date", () => {
  const issued = new Date(NOW.getTime() - 10 * DAY);
  rejects(() => assertExpiryAfterIssue(issued, issued), "EXPIRY_NOT_AFTER_ISSUE");
  rejects(() => assertExpiryAfterIssue(issued, new Date(issued.getTime() - DAY)), "EXPIRY_NOT_AFTER_ISSUE");
  accepts(() => assertExpiryAfterIssue(issued, new Date(issued.getTime() + DAY)));
  accepts(() => assertExpiryAfterIssue(issued, null));
});

test("an expired certificate cannot be verified, and the refusal names the expiry", () => {
  assert.throws(() => assertNotExpired(new Date(NOW.getTime() - DAY), NOW), (error: unknown) => {
    assert.ok(error instanceof CanineRuleError);
    assert.equal(error.code, "CERTIFICATE_EXPIRED");
    assert.match(error.message, /2027-01-01/);
    return true;
  });
  accepts(() => assertNotExpired(new Date(NOW.getTime() + DAY), NOW));
  accepts(() => assertNotExpired(null, NOW));
});

// ---- the derived state ---------------------------------------------------------------

test("expiry is derived from the clock, so a stale row does not claim to be current", () => {
  const future = new Date(NOW.getTime() + DAY);
  const past = new Date(NOW.getTime() - DAY);

  assert.equal(deriveState("VERIFIED", future, NOW), "VERIFIED");
  assert.equal(deriveState("VERIFIED", past, NOW), "EXPIRED");
  assert.equal(deriveState("VERIFIED", null, NOW), "VERIFIED");
  assert.equal(deriveState("PENDING", null, NOW), "PENDING");
  assert.equal(deriveState("REJECTED", null, NOW), "REJECTED");
});

test("a rejected claim is never reported as expired, because the rejection is the decision", () => {
  assert.equal(deriveState("REJECTED", new Date(NOW.getTime() - DAY), NOW), "REJECTED");
});

// ---- the input contract --------------------------------------------------------------

test("server-owned fields are refused rather than ignored", () => {
  const base = { kind: "PEDIGREE", issuer: "Kennel Club", issuedAt: "2026-12-01" };
  for (const extra of [{ status: "VERIFIED" }, { verifiedById: "someone" }, { verifiedAt: "2026-12-02" }, { recordedById: "someone" }, { rejectionReason: null }]) {
    assert.throws(() => certificateInput.parse({ ...base, ...extra }), ZodError);
  }
  accepts(() => certificateInput.parse(base));
});

test("an unknown certificate kind is refused, so a typo cannot become a new category", () => {
  assert.throws(() => certificateInput.parse({ kind: "PASSPORT", issuer: "X", issuedAt: "2026-12-01" }), ZodError);
});

test("a decision must name one of the two decisions", () => {
  assert.throws(() => decisionInput.parse({ decision: "APPROVE" }), ZodError);
  accepts(() => decisionInput.parse({ decision: "VERIFY" }));
  accepts(() => decisionInput.parse({ decision: "REJECT", reason: "mismatch" }));
});
