import { test } from "node:test";
import assert from "node:assert/strict";
import { hasCapability, isReadOnly, type Actor } from "../../src/lib/permissions";

function actor(role: Actor["role"], overrides: Partial<Actor> = {}): Actor {
  return { id: "u1", name: "Test", role, canAccessRecipes: false, canAccessFinance: false, ...overrides };
}

test("administrator can manage the organisation and see restricted records", () => {
  const admin = actor("ADMIN");
  for (const capability of ["user:manage", "division:manage", "recipe:read", "recipe:write", "finance:read", "finance:write", "audit:read"] as const) {
    assert.equal(hasCapability(admin, capability), true, capability);
  }
  assert.equal(isReadOnly(admin), false);
});

test("executive is read-only but sees finance and management reports", () => {
  const executive = actor("EXECUTIVE");
  assert.equal(hasCapability(executive, "finance:read"), true);
  assert.equal(hasCapability(executive, "reports:read:all"), true);
  assert.equal(hasCapability(executive, "finance:write"), false);
  assert.equal(hasCapability(executive, "ops:write"), false);
  assert.equal(hasCapability(executive, "recipe:read"), false);
  assert.equal(isReadOnly(executive), true);
});

test("executive account flags cannot grant finance or recipe writes", () => {
  const executive = actor("EXECUTIVE", { canAccessRecipes: true, canAccessFinance: true });
  assert.equal(hasCapability(executive, "finance:read"), true);
  assert.equal(hasCapability(executive, "recipe:read"), true);
  assert.equal(hasCapability(executive, "finance:write"), false);
  assert.equal(hasCapability(executive, "recipe:write"), false);
  assert.equal(isReadOnly(executive), true);
});

test("operations manager runs daily work but cannot read recipes or finance", () => {
  const manager = actor("OPERATIONS_MANAGER");
  assert.equal(hasCapability(manager, "ops:write"), true);
  assert.equal(hasCapability(manager, "sales:write"), true);
  assert.equal(hasCapability(manager, "asset:write"), true);
  assert.equal(hasCapability(manager, "recipe:read"), false);
  assert.equal(hasCapability(manager, "finance:read"), false);
  assert.equal(hasCapability(manager, "user:manage"), false);
});

test("marketing can sell but cannot change operational or financial records", () => {
  const marketing = actor("MARKETING");
  assert.equal(hasCapability(marketing, "sales:write"), true);
  assert.equal(hasCapability(marketing, "ops:write"), false);
  assert.equal(hasCapability(marketing, "finance:read"), false);
  assert.equal(hasCapability(marketing, "recipe:read"), false);
});

test("explicit flags grant restricted access without changing the role", () => {
  const trusted = actor("OPERATIONS_MANAGER", { canAccessRecipes: true, canAccessFinance: true });
  assert.equal(hasCapability(trusted, "recipe:read"), true);
  assert.equal(hasCapability(trusted, "recipe:write"), true);
  assert.equal(hasCapability(trusted, "finance:read"), true);
  assert.equal(hasCapability(trusted, "finance:write"), true);
});
