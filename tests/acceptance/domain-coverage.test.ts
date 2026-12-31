import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FARM_DOMAINS,
  describe,
  findings,
  loadCorpus,
  measure,
  tally,
  type Corpus,
  type DomainClaim
} from "./domain-contract";

const corpus = loadCorpus();

function withCorpus(overrides: Partial<Corpus>): Corpus {
  return {
    models: overrides.models ?? corpus.models,
    routes: overrides.routes ?? corpus.routes,
    testExists: overrides.testExists ?? corpus.testExists
  };
}

test("the directive's fifteen domains are declared exactly once, in order", () => {
  assert.equal(FARM_DOMAINS.length, 15);
  assert.deepEqual(
    FARM_DOMAINS.map((domain) => domain.id),
    Array.from({ length: 15 }, (_, index) => index + 1)
  );
  assert.equal(new Set(FARM_DOMAINS.map((domain) => domain.title)).size, 15);
});

test("the evidence corpus is real, so the measurement is not trivially empty", () => {
  assert.ok(corpus.models.size >= 30, `expected the Prisma schema to expose models, saw ${corpus.models.size}`);
  assert.ok(corpus.routes.size >= 60, `expected the API route tree, saw ${corpus.routes.size}`);
  assert.ok(corpus.testExists("tests/unit/permissions.test.ts") === true, "sanity: a real test file must resolve");
  assert.ok(corpus.testExists("tests/unit/does-not-exist.test.ts") === false, "sanity: a missing path must not resolve");
});

test("every domain measures at or above its declared floor", () => {
  const problems = findings(FARM_DOMAINS, corpus);
  const table = FARM_DOMAINS.map((domain) => {
    const result = measure(domain, corpus);
    return `  ${domain.id}. ${domain.title}: declared ${domain.state}, measured ${result.measured}` +
      (result.missing.models.length + result.missing.routes.length + result.missing.tests.length
        ? ` (absent: ${describe(result.missing)})`
        : "");
  }).join("\n");
  assert.deepEqual(problems, [], `${problems.join("\n")}\n\nmeasured table:\n${table}`);
});

test("the measured tally is reported and no domain regressed below the audit baseline", () => {
  const counts = tally(FARM_DOMAINS, corpus);
  assert.equal(counts.PRESENT + counts.PARTIAL + counts.ABSENT, 15);
  // Floors measured at `3fccbad`: 10 PRESENT / 5 PARTIAL / 0 ABSENT, 11 PRESENT once domain 8
  // (procurement) closed, 12 once domain 14 (AI-assisted capture with human verification)
  // closed, 13 once domain 5 (canine operations) closed, and 14 once domain 13 (reporting and
  // forecasting) gained a forecast path. A floor, not an equality, so completing another domain
  // is a pass rather than a test failure.
  assert.ok(counts.PRESENT >= 14, `PRESENT domains fell to ${counts.PRESENT}; the audit measured 14`);
  assert.ok(counts.ABSENT <= 0, `ABSENT domains grew to ${counts.ABSENT}; the audit measured 0`);
});

test("a PRESENT domain resolves every declared item; a domain with no evidence resolves none", () => {
  const present = FARM_DOMAINS.find((domain) => domain.state === "PRESENT");
  assert.ok(present, "the contract must contain at least one PRESENT domain");

  const resolvedPresent = measure(present, corpus);
  assert.equal(resolvedPresent.measured, "PRESENT");
  assert.equal(resolvedPresent.found, resolvedPresent.declared);
  assert.deepEqual(resolvedPresent.missing, { models: [], routes: [], tests: [] });

  // `state` is a floor at the base revision and improvement is explicitly allowed, so the
  // corpus is not required to still contain an ABSENT domain. The "resolves none" leg is a
  // property of `measure`, demonstrated on a claim with no evidence rather than skipped.
  const noEvidence: DomainClaim = {
    id: 98,
    title: "synthetic domain with no evidence",
    state: "ABSENT",
    requires: { models: ["NoSuchModelAnywhere"], routes: ["no-such-route"], tests: ["tests/unit/no-such.test.ts"] },
    gap: ["synthetic"]
  };
  const resolvedAbsent = measure(noEvidence, corpus);
  assert.equal(resolvedAbsent.measured, "ABSENT");
  assert.equal(resolvedAbsent.found, 0);
});

test("negative control: a domain claiming PRESENT without its evidence is reported", () => {
  const claim: DomainClaim = {
    id: 99,
    title: "synthetic domain with no evidence",
    state: "PRESENT",
    requires: { models: ["NoSuchModelAnywhere"], routes: ["no-such-route"], tests: ["tests/unit/no-such.test.ts"] },
    gap: []
  };
  const problems = findings([claim], corpus);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /declared PRESENT but measures ABSENT/);
  assert.equal(measure(claim, corpus).measured, "ABSENT");
});

test("negative control: removing real evidence regresses a PRESENT domain and is reported", () => {
  const auditDomain = FARM_DOMAINS.find((domain) => domain.id === 15);
  assert.ok(auditDomain);
  const degraded = withCorpus({ models: new Set([...corpus.models].filter((model) => model !== "AuditEvent")) });

  assert.equal(measure(auditDomain, degraded).measured, "PARTIAL");
  const problems = findings([auditDomain], degraded);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /declared PRESENT but measures PARTIAL/);
  assert.match(problems[0], /models=AuditEvent/);
});

test("positive control: a declared gap closes without a false failure when evidence arrives", () => {
  // The claim is synthetic on purpose. Pinning a live domain's declared state here would mean
  // closing that domain's gap reddens the control that exists to prove closing a gap is safe.
  const withGap: DomainClaim = {
    id: 97,
    title: "synthetic domain with real evidence names",
    state: "ABSENT",
    requires: {
      models: ["FacilityMaintenance"],
      routes: ["facilities"],
      tests: ["tests/atomicity/facilities.test.ts"]
    },
    gap: ["synthetic gap"]
  };

  const improved = withCorpus({
    models: new Set([...corpus.models, "FacilityMaintenance"]),
    routes: new Set([...corpus.routes, "facilities"]),
    testExists: (path) => path === "tests/atomicity/facilities.test.ts" || corpus.testExists(path)
  });

  assert.equal(measure(withGap, improved).measured, "PRESENT");
  // Improvement is a pass: the floor is a minimum, not an equality. The stale gap is prose, not a gate.
  assert.deepEqual(
    findings([withGap], improved).filter((problem) => /measures/.test(problem)),
    []
  );
});

test("a gap is mandatory for every domain that is not PRESENT, so absence is never vague", () => {
  // Hermetic corpus: this control must not depend on any real model name staying in the schema.
  const silent: DomainClaim = {
    id: 98,
    title: "synthetic partial domain with no recorded gap",
    state: "PARTIAL",
    requires: { models: ["__present__", "__absent__"], routes: [], tests: [] },
    gap: []
  };
  const hermetic: Corpus = { models: new Set(["__present__"]), routes: new Set(), testExists: () => false };
  assert.equal(measure(silent, hermetic).measured, "PARTIAL");
  const problems = findings([silent], hermetic);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /records no gap/);
});
