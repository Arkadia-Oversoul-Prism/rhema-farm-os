/**
 * The two honesty rules of the workforce domain, exercised without a database.
 *
 * A roster is only trustworthy if an invitation is not counted as cover and a claim of competence is
 * not counted as competence. Both properties are cheap to state and easy to lose, so they are pinned
 * here and again against the real service in `tests/atomicity/workforce.test.ts`.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assessCompetencies,
  assessCoverage,
  coverCount,
  effectiveCompetencyState,
  responsibilityGrantsAuthority
} from "../../src/lib/workforce-rules";

test("an invitation is not cover, and neither is a decline or a no-show", () => {
  const assignments = [
    { status: "INVITED" },
    { status: "DECLINED" },
    { status: "NO_SHOW" },
    { status: "CONFIRMED" },
    { status: "COMPLETED" }
  ];
  assert.equal(coverCount(assignments), 2);
  assert.equal(assessCoverage(2, assignments).state, "FILLED");
  assert.equal(assessCoverage(1, assignments).state, "OVERSTAFFED");
});

test("a shift with no recorded headcount reports unknown cover, not full cover", () => {
  const assignments = [{ status: "CONFIRMED" }, { status: "CONFIRMED" }];
  const coverage = assessCoverage(null, assignments);
  // The dangerous reading is FILLED: it would invent a requirement nobody stated.
  assert.equal(coverage.state, "UNKNOWN");
  assert.equal(coverage.required, null);
  assert.equal(coverage.shortfall, null);
  assert.equal(coverage.confirmed, 2);
  assert.match(coverage.note, /cannot be judged/);
});

test("a stated headcount grades the shortfall and never hides it behind a zero", () => {
  assert.deepEqual(
    [assessCoverage(3, []).state, assessCoverage(3, [{ status: "CONFIRMED" }]).state, assessCoverage(3, [
      { status: "CONFIRMED" },
      { status: "CONFIRMED" },
      { status: "CONFIRMED" }
    ]).state],
    ["UNFILLED", "PARTIAL", "FILLED"]
  );
  const partial = assessCoverage(3, [{ status: "CONFIRMED" }]);
  assert.equal(partial.shortfall, 2);
  const filled = assessCoverage(3, [
    { status: "CONFIRMED" },
    { status: "COMPLETED" },
    { status: "CONFIRMED" }
  ]);
  assert.equal(filled.shortfall, 0);
  // An explicit zero requirement is a real statement, so it is FILLED rather than UNKNOWN.
  assert.equal(assessCoverage(0, []).state, "FILLED");
});

test("a lapsed assessment is expired at read time, not still current", () => {
  const now = new Date("2026-12-31T12:00:00Z");
  assert.equal(effectiveCompetencyState(null, now), "NONE");
  assert.equal(effectiveCompetencyState({ state: "CLAIMED" }, now), "CLAIMED");
  assert.equal(effectiveCompetencyState({ state: "REVOKED" }, now), "REVOKED");
  assert.equal(
    effectiveCompetencyState({ state: "ASSESSED", expiresAt: new Date("2027-06-01T00:00:00Z") }, now),
    "ASSESSED"
  );
  assert.equal(
    effectiveCompetencyState({ state: "ASSESSED", expiresAt: new Date("2026-12-01T00:00:00Z") }, now),
    "EXPIRED"
  );
  // A lapsed assessment stored as ASSESSED must not be promoted by an unparseable date either.
  assert.equal(effectiveCompetencyState({ state: "ASSESSED", expiresAt: "not-a-date" }, now), "ASSESSED");
});

test("a claim of competence never satisfies a mandatory requirement", () => {
  const requirements = [
    { competencyId: "c-forklift", name: "Forklift", mandatory: true },
    { competencyId: "c-firstaid", name: "First aid", mandatory: false }
  ];

  assert.equal(assessCompetencies(requirements, {}).verdict, "INCOMPLETE");
  assert.equal(
    assessCompetencies(requirements, { "c-forklift": { state: "CLAIMED" }, "c-firstaid": { state: "CLAIMED" } }).verdict,
    "INCOMPLETE"
  );

  const missing = assessCompetencies(requirements, { "c-forklift": { state: "CLAIMED" } });
  assert.deepEqual(missing.missing.map((entry) => entry.competencyId), ["c-forklift"]);
  assert.deepEqual(missing.gaps.map((entry) => entry.competencyId), ["c-firstaid"]);

  assert.equal(
    assessCompetencies(requirements, { "c-forklift": { state: "ASSESSED" } }).verdict,
    "VERIFIED_WITH_GAPS"
  );
  assert.equal(
    assessCompetencies(requirements, {
      "c-forklift": { state: "ASSESSED" },
      "c-firstaid": { state: "ASSESSED" }
    }).verdict,
    "VERIFIED"
  );
});

test("an expired assessment reopens the requirement it used to satisfy", () => {
  const now = new Date("2026-12-31T12:00:00Z");
  const requirements = [{ competencyId: "c-forklift", name: "Forklift", mandatory: true }];
  assert.equal(
    assessCompetencies(requirements, { "c-forklift": { state: "ASSESSED", expiresAt: "2026-01-01T00:00:00Z" } }, now)
      .verdict,
    "INCOMPLETE"
  );
});

test("a shift that declares no competency is no-requirement, not verified", () => {
  // "Nothing was asked for" is not "everything was proven"; collapsing the two would let a
  // product read a no-requirement shift as a competence-verified one.
  assert.equal(assessCompetencies([], {}).verdict, "NO_REQUIREMENT");
});

test("a recorded responsibility grants no authority", () => {
  assert.equal(responsibilityGrantsAuthority(), false);
});
