/**
 * Domain 9 must not narrow the executive and operational authority model.
 *
 * The directive's constraint is specific: the Chief of Operations' responsibilities must not be
 * artificially restricted to one division. The way this domain could break it is by making a
 * recorded responsibility part of the authorization decision, so the surface that decides access is
 * inspected directly rather than trusted.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROLE_LABELS, hasCapability, type Actor, type Capability } from "../../src/lib/permissions";
import { divisionScope, hasOrgWideAccess } from "../../src/lib/access";

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), "utf8");

const coo: Actor = {
  id: "u-coo",
  orgId: "org-1",
  name: "Chief of Operations",
  role: "OPERATIONS_MANAGER",
  canAccessRecipes: false,
  canAccessFinance: false
};

const PROBED: Capability[] = ["ops:read", "ops:write", "user:manage", "division:manage", "audit:read"];

test("the Chief of Operations keeps the operational capability set, and it is division-free", () => {
  assert.equal(ROLE_LABELS.OPERATIONS_MANAGER, "Chief of Operations");
  assert.deepEqual(
    Object.fromEntries(PROBED.map((capability) => [capability, hasCapability(coo, capability)])),
    { "ops:read": true, "ops:write": true, "user:manage": false, "division:manage": false, "audit:read": false }
  );
  // A capability is a function of role and explicit flags; there is no division argument to narrow.
  assert.equal(hasCapability.length, 2);
});

test("the Chief of Operations is not org-wide, so its remit is the union of its division grants", () => {
  assert.equal(hasOrgWideAccess(coo), false);
  assert.deepEqual(divisionScope(["poultry", "rabbitry", "aquaculture"]), {
    divisionId: { in: ["poultry", "rabbitry", "aquaculture"] }
  });
});

test("a responsibility can span divisions, because the schema cannot hold one per person", () => {
  const schema = read("prisma/schema.prisma");
  const model = schema.slice(schema.indexOf("model OperationalResponsibility"), schema.indexOf("model OperationalResponsibility") + 1400);
  assert.ok(model.length > 0, "OperationalResponsibility must be declared");
  // ORGANISATION scope is what lets one role be accountable across divisions.
  assert.match(schema, /enum ResponsibilityScope \{[^}]*ORGANISATION[^}]*\}/);
  // No uniqueness on userId: a person may hold several responsibilities, in several divisions.
  assert.doesNotMatch(model, /@@unique\(\[userId\]\)/);
  assert.doesNotMatch(model, /@unique\s*$/m);
});

test("authority never reads a recorded responsibility", () => {
  // If any of these surfaces consulted responsibilities, recording one would grant or restrict
  // authority. They must be silent on the concept.
  for (const path of ["src/lib/access.ts", "src/lib/permissions.ts", "src/lib/session.ts"]) {
    const source = read(path).toLowerCase();
    assert.ok(!source.includes("responsibility"), `${path} must not decide access from a responsibility`);
  }
});

test("the workforce service authorises by capability and division grant", () => {
  const service = read("src/lib/services/workforce.ts");
  // Both predicates must be present, or the domain would accept writes on a session alone.
  assert.match(service, /hasCapability\(actor, "ops:write"\)/);
  assert.match(service, /assertDivisionAccess\(actor, data\.divisionId, "WRITE"\)/);
  // Grading competence is a report, never a refusal: the assignment path may grade a person, but
  // it must not branch on the verdict or refuse because of it.
  const assignShift = service.slice(service.indexOf("export async function assignShift"));
  const body = assignShift.slice(0, assignShift.indexOf("export async function", 10));
  assert.ok(body.includes("gradeAssignment"), "the assignment must still report the competence grade");
  assert.ok(!/verdict/.test(body), "an assignment must not branch on a competency verdict");
  assert.ok(!/INCOMPLETE/.test(body), "a missing mandatory competency must not refuse a roster decision");
});
