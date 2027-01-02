import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  ABSENT_REVISION,
  CONFLICT_SOURCE_PAIR,
  PLACEHOLDER_TOKENS,
  REVISION_ENV_VARS,
  classify,
  describe as describeValue,
  isPlaceholder,
  isRevision,
  normalize,
  resolveRevisionIdentity
} from "../../src/lib/integration/arkadia/revision";

/**
 * The probe is only worth having if it reports the truth about its own inputs.
 * These tests therefore concentrate on the *unavailable* cases. A revision that
 * resolves correctly is the easy half; the half that decides whether a deployment
 * claim is provable is whether absence, a placeholder, an invalid value and a
 * source disagreement are reported as such instead of being smoothed into a
 * revision.
 */

const FULL_SHA = "c49f6e6dd1e72d6aa4fa59670efc06942353ed4e";
const OTHER_SHA = "93acb10fec9466e01aef5335882129c1b4e31717";

const reader = (values: Record<string, string | undefined>) => (name: string) => values[name];

describe("revision classification", () => {
  test("accepts a full Git object name and an abbreviation", () => {
    assert.equal(classify(FULL_SHA), "revision");
    assert.equal(classify("93acb10"), "revision");
    assert.equal(isRevision(FULL_SHA), true);
  });

  test("folds case and surrounding whitespace, so a padded identifier is still usable", () => {
    assert.equal(normalize("  C49F6E6D  "), "c49f6e6d");
    assert.equal(classify(`  ${FULL_SHA.toUpperCase()}  `), "revision");
  });

  test("reports an empty value as absent and an explicit token as a placeholder", () => {
    assert.equal(classify(undefined), "absent");
    assert.equal(classify(""), "absent");
    assert.equal(classify("   "), "absent");
    assert.equal(classify("N/A"), "placeholder");
    assert.equal(classify("Unknown"), "placeholder");
    assert.equal(isPlaceholder("placeholder"), true);
  });

  test("rejects a branch name, a tag, a too-short and an over-long identifier", () => {
    for (const value of ["main", "v1.2.3", "93acb1", `${"a".repeat(41)}`, "release/2027-01"]) {
      assert.equal(classify(value), "invalid", `${value} must not be a revision`);
    }
  });

  test("a placeholder is never a revision, even when it looks like one", () => {
    for (const token of PLACEHOLDER_TOKENS) {
      assert.equal(isRevision(token), false, `${JSON.stringify(token)} must not be a revision`);
    }
  });

  test("the description names the shape of the problem and never echoes the value", () => {
    const secret = "postgresql://rhema:hunter2@db.internal:5432/prod";
    const text = describeValue(secret);
    assert.doesNotMatch(text, /hunter2/);
    assert.match(text, /invalid/);
    assert.match(describeValue(undefined), /absent/);
    assert.match(describeValue("n/a"), /placeholder/);
    assert.match(describeValue(FULL_SHA), /valid revision/);
  });
});

describe("revision resolution", () => {
  test("nothing configured resolves to the canonical absent value and is reported as such", () => {
    const identity = resolveRevisionIdentity(reader({}));
    assert.equal(identity.source_revision, ABSENT_REVISION);
    assert.equal(identity.revision_source, null);
    assert.equal(identity.metadata_present, false);
    assert.equal(identity.revision_conflict, false);
  });

  test("a provider-injected commit is resolved and attributed to its source", () => {
    const identity = resolveRevisionIdentity(reader({ RENDER_GIT_COMMIT: FULL_SHA }));
    assert.equal(identity.source_revision, FULL_SHA);
    assert.equal(identity.revision_source, "RENDER_GIT_COMMIT");
    assert.equal(identity.metadata_present, true);
  });

  test("the product-specific variable outranks the provider variable", () => {
    const identity = resolveRevisionIdentity(
      reader({ RHEMA_FARM_OS_SOURCE_REVISION: OTHER_SHA, RENDER_GIT_COMMIT: OTHER_SHA })
    );
    assert.equal(identity.revision_source, "RHEMA_FARM_OS_SOURCE_REVISION");
  });

  test("an unusable higher-precedence value is skipped, not reported", () => {
    const identity = resolveRevisionIdentity(
      reader({ RHEMA_FARM_OS_SOURCE_REVISION: "n/a", RENDER_GIT_COMMIT: FULL_SHA })
    );
    assert.equal(identity.source_revision, FULL_SHA);
    assert.equal(identity.revision_source, "RENDER_GIT_COMMIT");
  });

  test("NEGATIVE CONTROL: only placeholders and invalid values configured is still absent", () => {
    const identity = resolveRevisionIdentity(
      reader({ RHEMA_FARM_OS_SOURCE_REVISION: "", RENDER_GIT_COMMIT: "not-a-sha" })
    );
    assert.equal(identity.source_revision, ABSENT_REVISION);
    assert.equal(identity.metadata_present, false);
    assert.equal(identity.revision_source, null);
  });

  test("NEGATIVE CONTROL: an invalid value is never promoted into source_revision", () => {
    const identity = resolveRevisionIdentity(reader({ GIT_COMMIT: "release-candidate" }));
    assert.equal(identity.metadata_present, false);
    assert.notEqual(identity.source_revision, "release-candidate");
    assert.equal(identity.source_revision, ABSENT_REVISION);
  });

  test("two valid disagreeing sources are reported as a conflict", () => {
    const identity = resolveRevisionIdentity(
      reader({
        [CONFLICT_SOURCE_PAIR[0]]: OTHER_SHA,
        [CONFLICT_SOURCE_PAIR[1]]: FULL_SHA
      })
    );
    assert.equal(identity.revision_conflict, true);
  });

  test("two valid agreeing sources are not a conflict", () => {
    const identity = resolveRevisionIdentity(
      reader({
        [CONFLICT_SOURCE_PAIR[0]]: FULL_SHA,
        [CONFLICT_SOURCE_PAIR[1]]: FULL_SHA
      })
    );
    assert.equal(identity.revision_conflict, false);
  });

  test("one valid and one unusable source is precedence, not a conflict", () => {
    const identity = resolveRevisionIdentity(
      reader({ [CONFLICT_SOURCE_PAIR[0]]: "n/a", [CONFLICT_SOURCE_PAIR[1]]: FULL_SHA })
    );
    assert.equal(identity.revision_conflict, false);
    assert.equal(identity.source_revision, FULL_SHA);
  });

  test("only a validated value is echoed; every other source contributes its classification alone", () => {
    const identity = resolveRevisionIdentity(
      reader({ RENDER_GIT_COMMIT: "  not-a-sha  ", GIT_SHA: FULL_SHA.toUpperCase() })
    );
    assert.deepEqual(Object.keys(identity.revision_sources).sort(), [...CONFLICT_SOURCE_PAIR].sort());
    assert.equal(identity.revision_sources.RENDER_GIT_COMMIT.value, null);
    assert.equal(identity.revision_sources.RENDER_GIT_COMMIT.classification, "invalid");
    assert.equal(identity.source_revision, FULL_SHA);
  });

  test("resolution inspects a fixed allowlist of variables and nothing else", () => {
    const seen: string[] = [];
    resolveRevisionIdentity((name) => {
      seen.push(name);
      return undefined;
    });
    const unexpected = seen.filter((name) => !(REVISION_ENV_VARS as readonly string[]).includes(name));
    assert.deepEqual(unexpected, [], "the probe must not consult variables outside the allowlist");
  });
});
