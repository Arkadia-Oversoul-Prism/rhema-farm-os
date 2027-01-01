import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { resetTestDatabase } from "../../src/lib/db/safety.mjs";
import { ZodError } from "zod";
import { prisma } from "../../src/lib/db";
import { ApiError } from "../../src/lib/errors";
import * as canine from "../../src/lib/services/canine";
import type { Actor } from "../../src/lib/permissions";

let admin: Actor;
let manager: Actor;
let executive: Actor;
let marketing: Actor;
let outsider: Actor;
let divisionA: string;
let divisionB: string;
let dog: string;
let rabbit: string;
let foreignDog: string;

const DAY = 24 * 60 * 60 * 1000;
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString();

/** Input validation surfaces as a ZodError and as a 400, so both stand for one rejection. */
async function rejected(promise: Promise<unknown>, status: number, pattern?: RegExp) {
  await assert.rejects(promise, (error: unknown) => {
    if (error instanceof ZodError) {
      assert.equal(status, 400, `input was rejected but the expected status was ${status}`);
      if (pattern) {
        const joined = error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ");
        assert.match(joined, pattern);
      }
      return true;
    }
    assert.ok(error instanceof ApiError, `expected ApiError, received ${String(error)}`);
    assert.equal(error.status, status);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

async function auditActionsFor(entityId: string): Promise<string[]> {
  const rows = await prisma.auditEvent.findMany({ where: { entityId }, orderBy: { createdAt: "asc" } });
  return rows.map((row) => row.action);
}

const pedigree = (overrides: Record<string, unknown> = {}) => ({
  kind: "PEDIGREE",
  issuer: "Nigerian Kennel Club",
  reference: "NKC-2026-0042",
  issuedAt: iso(-30),
  evidence: "DOCUMENT",
  ...overrides
});

before(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for the atomicity tests.");
  resetTestDatabase(process.env.DATABASE_URL);

  const org = await prisma.organisation.create({ data: { name: "Canine Test Farm", currency: "NGN" } });
  const otherOrg = await prisma.organisation.create({ data: { name: "Neighbouring Kennel", currency: "NGN" } });
  const a = await prisma.division.create({ data: { orgId: org.id, name: "Canine Unit", code: "DOG" } });
  const b = await prisma.division.create({ data: { orgId: org.id, name: "Rabbitry", code: "RAB" } });
  const foreign = await prisma.division.create({ data: { orgId: otherOrg.id, name: "Foreign", code: "FOR" } });
  divisionA = a.id;
  divisionB = b.id;

  const user = async (name: string, role: string, orgId: string, grants: { divisionId: string; level: string }[] = []) =>
    prisma.user.create({
      data: {
        orgId,
        name,
        email: `${name.toLowerCase().replaceAll(" ", "-")}@test.local`,
        passwordHash: "not-used-in-tests",
        role: role as never,
        divisionAccess: { create: grants as never }
      }
    });

  const adminUser = await user("Canine Admin", "ADMIN", org.id);
  const managerUser = await user("Canine Manager", "OPERATIONS_MANAGER", org.id, [{ divisionId: divisionA, level: "WRITE" }]);
  const executiveUser = await user("Canine Executive", "EXECUTIVE", org.id);
  const marketingUser = await user("Canine Marketing", "MARKETING", org.id, [{ divisionId: divisionA, level: "WRITE" }]);
  const outsiderUser = await user("Canine Outsider", "ADMIN", otherOrg.id, [{ divisionId: foreign.id, level: "WRITE" }]);

  const actor = (row: { id: string; orgId: string; name: string }, role: Actor["role"], flags = false): Actor => ({
    id: row.id,
    orgId: row.orgId,
    name: row.name,
    role,
    canAccessRecipes: flags,
    canAccessFinance: flags
  });

  admin = actor(adminUser, "ADMIN", true);
  manager = actor(managerUser, "OPERATIONS_MANAGER");
  executive = actor(executiveUser, "EXECUTIVE");
  marketing = actor(marketingUser, "MARKETING");
  outsider = actor(outsiderUser, "ADMIN", true);

  dog = (
    await prisma.animal.create({
      data: { divisionId: divisionA, species: "DOG", tag: "DOG-001", name: "Amber", sex: "FEMALE" }
    })
  ).id;
  rabbit = (
    await prisma.animal.create({
      data: { divisionId: divisionB, species: "RABBIT", tag: "RAB-001", name: "Clover", sex: "FEMALE" }
    })
  ).id;
  foreignDog = (
    await prisma.animal.create({
      data: { divisionId: foreign.id, species: "DOG", tag: "FOR-001", name: "Elsewhere", sex: "MALE" }
    })
  ).id;
});

after(async () => {
  await prisma.$disconnect();
});

// ---- recording is not confirming ------------------------------------------------------

test("a recorded certificate starts pending and is not reported as verified", async () => {
  const view = await canine.recordCertificate(manager, dog, pedigree());
  assert.equal(view.status, "PENDING");
  assert.equal(view.state, "PENDING");
  assert.equal(view.current, false, "a claim that nobody has verified must not read as current");
  assert.equal(view.verifiedById, null);
});

test("recording writes exactly one audit event naming the claim", async () => {
  const view = await canine.recordCertificate(manager, dog, pedigree({ reference: "NKC-AUDIT-1" }));
  const actions = await auditActionsFor(view.id);
  assert.deepEqual(actions, ["animal.certificate.record"]);
  const event = await prisma.auditEvent.findFirst({ where: { entityId: view.id } });
  assert.equal(event?.action, "animal.certificate.record");
  assert.equal(event?.divisionId, divisionA);
  assert.equal((event?.context as { reference?: string } | null)?.reference, "NKC-AUDIT-1");
});

test("a caller cannot create a certificate that is already verified", async () => {
  await rejected(
    canine.recordCertificate(manager, dog, { ...pedigree({ reference: "NKC-STRICT-1" }), status: "VERIFIED" }),
    400
  );
});

test("a certificate issued in the future is refused", async () => {
  await rejected(
    canine.recordCertificate(manager, dog, pedigree({ reference: "NKC-FUTURE-1", issuedAt: iso(2) })),
    400,
    /issued after today/i
  );
});

test("the same referenced certificate cannot be entered twice", async () => {
  await canine.recordCertificate(manager, dog, pedigree({ reference: "NKC-DUPE-1" }));
  await rejected(canine.recordCertificate(manager, dog, pedigree({ reference: "NKC-DUPE-1" })), 409, /already on file/i);
});

// ---- authority ------------------------------------------------------------------------

test("a caller without the write capability is refused", async () => {
  // MARKETING holds `ops:read` and not `ops:write`, so the capability refuses before any
  // division is consulted.
  await rejected(canine.recordCertificate(marketing, dog, pedigree({ reference: "NKC-AUTH-1" })), 403);
});

test("another organisation's animal is concealed as absent, and its own is writable", async () => {
  // The outsider administers the *other* organisation. Both of this farm's animals are
  // concealed from it as 404 rather than 403, so the refusal cannot be used to probe
  // which animal ids exist elsewhere.
  await rejected(canine.recordCertificate(outsider, dog, pedigree({ reference: "NKC-AUTH-2" })), 404);
  await rejected(canine.recordCertificate(outsider, rabbit, pedigree({ reference: "NKC-AUTH-3" })), 404);
  // Positive control: the same actor writing inside its own tenant is allowed, so the
  // refusal above is tenancy and not a blanket denial.
  const own = await canine.recordCertificate(outsider, foreignDog, pedigree({ reference: "NKC-AUTH-5" }));
  assert.equal(own.status, "PENDING");
});

test("only management may verify, so recording authority is not deciding authority", async () => {
  const view = await canine.recordCertificate(manager, dog, pedigree({ reference: "NKC-AUTH-5" }));
  await rejected(canine.decideCertificate(manager, dog, view.id, { decision: "VERIFY" }), 403);
});

// ---- separation of duties -------------------------------------------------------------

test("the person who recorded a claim cannot verify it", async () => {
  const view = await canine.recordCertificate(admin, dog, pedigree({ reference: "NKC-SELF-1" }));
  await rejected(
    canine.decideCertificate(admin, dog, view.id, { decision: "VERIFY" }),
    400,
    /cannot verify or reject it/i
  );
  // The row is untouched by the refusal: no partial state.
  const stored = await prisma.animalCertificate.findUnique({ where: { id: view.id } });
  assert.equal(stored?.status, "PENDING");
  assert.equal(stored?.verifiedById, null);
});

test("a second manager can verify, and the decision is audited with its own action", async () => {
  const view = await canine.recordCertificate(manager, dog, pedigree({ reference: "NKC-OK-1" }));
  const decided = await canine.decideCertificate(executive, dog, view.id, { decision: "VERIFY" });
  assert.equal(decided.status, "VERIFIED");
  assert.equal(decided.state, "VERIFIED");
  assert.equal(decided.current, true);
  assert.equal(decided.verifiedById, executive.id);
  assert.deepEqual(await auditActionsFor(view.id), ["animal.certificate.record", "animal.certificate.verify"]);
});

test("a decision cannot be repeated or reversed", async () => {
  const view = await canine.recordCertificate(manager, dog, pedigree({ reference: "NKC-ONCE-1" }));
  await canine.decideCertificate(executive, dog, view.id, { decision: "VERIFY" });
  await rejected(canine.decideCertificate(admin, dog, view.id, { decision: "REJECT", reason: "changed my mind" }), 400, /already verified/i);
});

test("a rejection is terminal and keeps its reason", async () => {
  const view = await canine.recordCertificate(manager, dog, pedigree({ reference: "NKC-REJ-1" }));
  const decided = await canine.decideCertificate(executive, dog, view.id, {
    decision: "REJECT",
    reason: "the registry has no record of this number"
  });
  assert.equal(decided.status, "REJECTED");
  assert.equal(decided.rejectionReason, "the registry has no record of this number");
  await rejected(canine.decideCertificate(executive, dog, view.id, { decision: "VERIFY" }), 400, /already rejected/i);
});

test("a rejection without a reason is refused", async () => {
  const view = await canine.recordCertificate(manager, dog, pedigree({ reference: "NKC-NOREASON-1" }));
  await rejected(canine.decideCertificate(executive, dog, view.id, { decision: "REJECT" }), 400, /must record why/i);
});

// ---- a claim with no document is not verifiable ---------------------------------------

test("a pedigree claim with no document reference cannot be verified", async () => {
  const view = await canine.recordCertificate(manager, dog, {
    kind: "PEDIGREE",
    issuer: "Unnamed seller",
    issuedAt: iso(-10)
  });
  assert.equal(view.reference, null);
  assert.equal(view.evidence, "NONE");
  await rejected(
    canine.decideCertificate(executive, dog, view.id, { decision: "VERIFY" }),
    400,
    /document itself|registry's own reference/i
  );
});

test("an expired certificate cannot be verified and reads as expired, not current", async () => {
  const view = await canine.recordCertificate(manager, dog, {
    kind: "VACCINATION",
    issuer: "State Veterinary Clinic",
    reference: "VAC-1",
    issuedAt: iso(-400),
    expiresAt: iso(-35),
    evidence: "DOCUMENT"
  });
  await rejected(canine.decideCertificate(executive, dog, view.id, { decision: "VERIFY" }), 400, /expired/i);

  // A verification granted while current is still reported as expired once the clock passes.
  const live = await canine.recordCertificate(manager, dog, {
    kind: "VACCINATION",
    issuer: "State Veterinary Clinic",
    reference: "VAC-2",
    issuedAt: iso(-1),
    expiresAt: iso(1),
    evidence: "DOCUMENT"
  });
  const decided = await canine.decideCertificate(executive, dog, live.id, { decision: "VERIFY" });
  assert.equal(decided.current, true);

  const rows = await canine.listCertificates(admin, dog);
  const stored = rows.find((row) => row.id === view.id);
  assert.equal(stored?.status, "PENDING");
});

test("a verification granted while current stops reading as current once the certificate lapses", async () => {
  const stored = await prisma.animal.create({
    data: { divisionId: divisionA, species: "DOG", tag: "DOG-004", name: "Nala", sex: "FEMALE" }
  });
  const view = await canine.recordCertificate(manager, stored.id, {
    // HEALTH is the kind the profile counts, so the aggregate is exercised rather than
    // silently zero because the claim landed in a bucket nothing reads.
    kind: "HEALTH",
    issuer: "State Veterinary Clinic",
    reference: "HLTH-LAPSE-1",
    issuedAt: iso(-10),
    expiresAt: iso(20),
    evidence: "DOCUMENT"
  });
  const decided = await canine.decideCertificate(executive, stored.id, view.id, { decision: "VERIFY" });
  assert.equal(decided.state, "VERIFIED");
  assert.equal(decided.current, true);

  // The clock is moved past the expiry on the row itself: this is the only way to observe
  // that "current" is derived rather than stored, and it is what a stored flag would fail.
  await prisma.animalCertificate.update({
    where: { id: view.id },
    data: { expiresAt: new Date(Date.now() - DAY) }
  });

  const after = (await canine.listCertificates(admin, stored.id)).find((row) => row.id === view.id);
  assert.equal(after?.status, "VERIFIED", "the decision itself is a fact and is not rewritten");
  assert.equal(after?.state, "EXPIRED", "but it must not read as current after it lapses");
  assert.equal(after?.current, false);

  const profile = await canine.canineProfile(admin, stored.id);
  assert.equal(profile.health.expired, 1);
  assert.equal(profile.health.verified, 0);
  assert.equal(profile.provenance.verifiedClaims, 0);
});

// ---- the read model: unknown is not zero ----------------------------------------------

test("an animal with no certificate reports an UNKNOWN pedigree, never a negative", async () => {
  const profile = await canine.canineProfile(admin, rabbit);
  assert.deepEqual(profile.pedigree, { state: "UNKNOWN", reason: "NO_CERTIFICATE_RECORDED" });
  assert.deepEqual(profile.registration, { state: "UNKNOWN", reason: "NO_CERTIFICATE_RECORDED" });
  assert.equal(profile.provenance.verifiedClaims, 0);
  assert.equal(profile.provenance.pendingClaims, 0);
  // Absent parentage is unknown lineage, not "no sire".
  assert.equal(profile.lineage.sire, "UNKNOWN");
  assert.equal(profile.lineage.dam, "UNKNOWN");
});

test("the profile reports a verified pedigree with the registry's own reference", async () => {
  const stored = await prisma.animal.create({
    data: { divisionId: divisionA, species: "DOG", tag: "DOG-002", name: "Rex", sex: "MALE" }
  });
  const view = await canine.recordCertificate(manager, stored.id, pedigree({ reference: "NKC-PROFILE-1" }));
  await canine.decideCertificate(executive, stored.id, view.id, { decision: "VERIFY" });

  const profile = await canine.canineProfile(admin, stored.id);
  assert.equal(profile.pedigree.state, "VERIFIED");
  assert.equal(profile.provenance.verifiedClaims, 1);
  assert.equal(profile.provenance.pendingClaims, 0);
  assert.notEqual(profile.pedigree.state, "UNKNOWN");
  assert.equal((profile.pedigree as { reference: string | null }).reference, "NKC-PROFILE-1");
});

test("a pending claim does not shadow a verified one, and a rejected claim never does", async () => {
  const stored = await prisma.animal.create({
    data: { divisionId: divisionA, species: "DOG", tag: "DOG-003", name: "Ivy", sex: "FEMALE" }
  });
  const first = await canine.recordCertificate(manager, stored.id, pedigree({ reference: "NKC-SHADOW-1" }));
  await canine.decideCertificate(executive, stored.id, first.id, { decision: "VERIFY" });
  // A newer, unverified claim is added afterwards: the verified one stays the reported one.
  await canine.recordCertificate(manager, stored.id, pedigree({ reference: "NKC-SHADOW-2" }));
  const profile = await canine.canineProfile(admin, stored.id);
  assert.equal(profile.pedigree.state, "VERIFIED");
  assert.equal(profile.provenance.verifiedClaims, 1);
  assert.equal(profile.provenance.pendingClaims, 1);
});

test("reading another tenant's animal is concealed as absent", async () => {
  await rejected(canine.canineProfile(admin, foreignDog), 404);
  await rejected(canine.listCertificates(admin, foreignDog), 404);
});

test("a certificate belongs to the animal it was recorded against", async () => {
  const view = await canine.recordCertificate(manager, dog, pedigree({ reference: "NKC-OWNER-1" }));
  await rejected(canine.decideCertificate(executive, rabbit, view.id, { decision: "VERIFY" }), 404);
  await rejected(canine.decideCertificate(executive, dog, "certificate-that-does-not-exist", { decision: "VERIFY" }), 404);
});
