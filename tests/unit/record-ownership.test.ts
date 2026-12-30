import { test } from "node:test";
import assert from "node:assert/strict";
import { hasOrgWideAccess, resolveRecordDivision } from "../../src/lib/access";
import { hasCapability, type Actor, type Capability, type Role } from "../../src/lib/permissions";
import { ApiError } from "../../src/lib/errors";

/**
 * A record with no division belongs to the whole organisation. Before this rule,
 * every `if (record.divisionId) assertDivisionAccess(...)` guard skipped such a
 * record and every division-scoped read filter failed to match it, so an actor
 * without organisation-wide access could write a row they could never read and
 * nobody could guard. These tests pin the refusal.
 *
 * The unit layer covers the reject path, which reaches no database. The accept
 * path needs a real division-access table and lives in
 * `tests/atomicity/record-ownership.test.ts`.
 */

const ROLES: Role[] = ["ADMIN", "EXECUTIVE", "OPERATIONS_MANAGER", "MARKETING"];

function actor(role: Role, overrides: Partial<Actor> = {}): Actor {
  return { id: "u1", orgId: "org-1", name: "Test", role, canAccessRecipes: false, canAccessFinance: false, ...overrides };
}

/** The capabilities that gate an operation which can create an ownerless record. */
const OWNERLESS_CREATING: Capability[] = ["asset:write", "sales:write", "finance:write", "ops:write"];

test("a non-org-wide actor cannot create a record that belongs to no division", async () => {
  for (const role of ROLES.filter((candidate) => !hasOrgWideAccess(actor(candidate)))) {
    await assert.rejects(
      () => resolveRecordDivision(actor(role), undefined, "WRITE"),
      (error: unknown) => error instanceof ApiError && error.status === 403,
      `${role} should be refused an ownerless record given no division at all`
    );
  }
});

test("a non-org-wide actor cannot create an ownerless record, so it fails closed", async () => {
  for (const role of ROLES.filter((candidate) => !hasOrgWideAccess(actor(candidate)))) {
    await assert.rejects(
      () => resolveRecordDivision(actor(role), null, "WRITE"),
      (error: unknown) => error instanceof ApiError && error.status === 403
    );
  }
});

test("every role that can write an ownerless-capable record is either org-wide or refused", async () => {
  const covered: Role[] = [];
  for (const role of ROLES) {
    const canWrite = OWNERLESS_CREATING.some((capability) => hasCapability(actor(role), capability));
    if (!canWrite) continue;
    covered.push(role);
    if (hasOrgWideAccess(actor(role))) {
      assert.equal(await resolveRecordDivision(actor(role), null, "WRITE"), null);
    } else {
      await assert.rejects(() => resolveRecordDivision(actor(role), null, "WRITE"));
    }
  }
  // The derivation must actually reach the roles that can write, or it proves nothing.
  assert.ok(covered.includes("OPERATIONS_MANAGER"), "the Chief of Operations must be covered");
  assert.ok(covered.includes("ADMIN"), "the administrator must be covered");
});

test("an org-wide actor keeps the organisation-level record it is allowed to create", async () => {
  for (const role of ROLES.filter((candidate) => hasOrgWideAccess(actor(candidate)))) {
    assert.equal(await resolveRecordDivision(actor(role), null, "WRITE"), null);
  }
});

test("the refusal names the rule instead of a bare 'forbidden'", async () => {
  await assert.rejects(
    () => resolveRecordDivision(actor("OPERATIONS_MANAGER"), null, "WRITE"),
    (error: unknown) =>
      error instanceof ApiError &&
      error.status === 403 &&
      /belong to no division/i.test(error.message) &&
      /organisation-wide/i.test(error.message)
  );
});
