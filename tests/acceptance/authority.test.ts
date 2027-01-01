/**
 * Farm OS must preserve its executive and operational authority model, and no role's responsibility
 * may be artificially narrowed to a single division. These are asserted against the real capability
 * matrix, the real division-scope builders and a real service guard.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ROLE_LABELS,
  hasCapability,
  isReadOnly,
  type Actor,
  type Capability
} from "../../src/lib/permissions";
import { divisionScope, hasOrgWideAccess } from "../../src/lib/access";

const coo: Actor = { id: "u-coo", orgId: "org-1", name: "Chief of Operations", role: "OPERATIONS_MANAGER", canAccessRecipes: false, canAccessFinance: false };
const admin: Actor = { id: "u-admin", orgId: "org-1", name: "Administrator", role: "ADMIN", canAccessRecipes: true, canAccessFinance: true };
const executive: Actor = { id: "u-exec", orgId: "org-1", name: "Executive", role: "EXECUTIVE", canAccessRecipes: false, canAccessFinance: false };

const PROBED_CAPABILITIES: Capability[] = [
  "ops:read",
  "ops:write",
  "asset:write",
  "asset:verify",
  "finance:read",
  "finance:write",
  "audit:read",
  "reports:read:all",
  "user:manage"
];

function matrix(actor: Actor): Record<string, boolean> {
  return Object.fromEntries(PROBED_CAPABILITIES.map((capability) => [capability, hasCapability(actor, capability)]));
}

test("the Chief of Operations role is an operations role, not a single-division grant", () => {
  assert.equal(ROLE_LABELS.OPERATIONS_MANAGER, "Chief of Operations");
  // Capability is a function of the role and explicit grants only. `hasCapability` accepts no
  // division, so no capability can be narrowed to one division by construction.
  assert.equal(hasCapability.length, 2);
  assert.deepEqual(matrix(coo), {
    "ops:read": true,
    "ops:write": true,
    "asset:write": true,
    "asset:verify": false,
    "finance:read": false,
    "finance:write": false,
    "audit:read": false,
    "reports:read:all": false,
    "user:manage": false
  });
  // The role is not org-wide; its reach is the union of its DivisionAccess rows, which the schema
  // permits to be many (unique on (userId, divisionId), never on userId alone).
  assert.equal(hasOrgWideAccess(coo), false);
  assert.deepEqual(divisionScope(["division-a", "division-b"]), { divisionId: { in: ["division-a", "division-b"] } });
});

test("division scope is always a concrete list, and an empty list stays empty", () => {
  // Superseded pin: this test used to assert `divisionScope(null) === {}`, i.e. that a null scope
  // meant "no filter". That sentinel was the cross-organisation hole: `visibleDivisionIds` returned
  // null for an org-wide role and every caller then queried unfiltered. The scope is now a list of
  // concrete division ids, so "everything" is expressed as those ids and can never mean "unfiltered".
  assert.deepEqual(divisionScope([]), { divisionId: { in: [] } });
  assert.deepEqual(divisionScope(["d1"]), { divisionId: { in: ["d1"] } });
  assert.equal(hasOrgWideAccess(admin), true);
  assert.equal(hasOrgWideAccess(executive), true);
});

test("a user may hold access to more than one division", () => {
  const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8");
  const access = /model\s+DivisionAccess\s*\{([\s\S]*?)\n\}/.exec(schema);
  assert.ok(access, "DivisionAccess must exist");
  assert.match(access[1], /@@unique\(\[userId, divisionId\]\)/);
  assert.doesNotMatch(access[1], /@@unique\(\[userId\]\)/);
  assert.match(access[1], /level\s+AccessLevel/);
});

test("the recorder of a record cannot confirm it: asset:write and asset:verify are separated", () => {
  assert.equal(hasCapability(coo, "asset:write"), true);
  assert.equal(hasCapability(coo, "asset:verify"), false);
  assert.equal(hasCapability(admin, "asset:verify"), true);
  assert.equal(hasCapability(executive, "asset:verify"), true);
  // Executive oversight is read-only for operations, and never a writer.
  assert.equal(isReadOnly(executive), true);
  assert.equal(hasCapability(executive, "ops:write"), false);
  assert.equal(isReadOnly(coo), false);
});

test("the verification service enforces that separation and demands evidence, before touching data", async () => {
  // The guard order matters: rejection happens before any query, so this is assertable without a database.
  process.env.DATABASE_URL ??= "postgresql://guard:guard@127.0.0.1:5432/guard_only?schema=public";
  const { verifyAsset } = await import("../../src/lib/services/assets");

  await assert.rejects(
    () => verifyAsset(coo, "asset-1", { verificationStatus: "VERIFIED", note: "seen on site" }),
    (error: { status?: number; message?: string }) =>
      error.status === 403 && /Only management can verify ownership/.test(error.message ?? "")
  );

  await assert.rejects(
    () => verifyAsset(admin, "asset-1", { verificationStatus: "VERIFIED" }),
    (error: { status?: number; message?: string }) =>
      error.status === 400 && /Record the evidence used for this decision/.test(error.message ?? "")
  );
});

test("a new record is created unverified: the client cannot supply a verification state", async () => {
  const { assetInput } = await import("../../src/lib/services/assets");
  const parsed = assetInput.parse({ name: "Borehole pump", category: "equipment", verificationStatus: "VERIFIED" });
  assert.equal("verificationStatus" in parsed, false);
});

test("auditability is a first-class record, not a log line", () => {
  const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8");
  const event = /model\s+AuditEvent\s*\{([\s\S]*?)\n\}/.exec(schema);
  assert.ok(event, "AuditEvent must exist");
  for (const field of ["actorId", "action", "entityType", "entityId"]) {
    assert.match(event[1], new RegExp(`${field}\\s+String`), `AuditEvent must record ${field}`);
  }
});
