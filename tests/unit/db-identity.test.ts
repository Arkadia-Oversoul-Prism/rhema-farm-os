import { test } from "node:test";
import assert from "node:assert/strict";
import { describeConnectionTarget } from "../../src/lib/db-identity";

test("describes a pooled Neon target without exposing credentials", () => {
  const target = describeConnectionTarget(
    "postgresql://farm_user:super-secret@ep-example-123-pooler.c-10.eu-central-1.aws.neon.tech/rhema_farm_os?sslmode=require"
  );
  assert.ok(target);
  assert.equal(target.provider, "neon");
  assert.equal(target.host, "ep-example-123-pooler.c-10.eu-central-1.aws.neon.tech");
  assert.equal(target.endpoint, "ep-example-123-pooler");
  assert.equal(target.pooler, true);
  assert.equal(target.region, "eu-central-1");
  assert.equal(target.databaseFromUrl, "rhema_farm_os");

  const serialised = JSON.stringify(target);
  assert.ok(!serialised.includes("super-secret"));
  assert.ok(!serialised.includes("farm_user"));
});

test("describes a direct Neon target and a local postgres target", () => {
  const direct = describeConnectionTarget(
    "postgresql://u:p@ep-hidden-pine-amipdgav.c-3.us-east-1.aws.neon.tech/rhema_farm_os"
  );
  assert.equal(direct?.provider, "neon");
  assert.equal(direct?.pooler, false);
  assert.equal(direct?.region, "us-east-1");

  const local = describeConnectionTarget(
    "postgresql://rhema:rhema_dev_password@127.0.0.1:5432/rhema_farm_os_test?schema=public"
  );
  assert.equal(local?.provider, "postgres");
  assert.equal(local?.host, "127.0.0.1");
  assert.equal(local?.region, null);
  assert.equal(local?.databaseFromUrl, "rhema_farm_os_test");
});

test("rejects missing, malformed and non-postgres targets", () => {
  assert.equal(describeConnectionTarget(undefined), null);
  assert.equal(describeConnectionTarget(""), null);
  assert.equal(describeConnectionTarget("not a url"), null);
  assert.equal(describeConnectionTarget("https://example.com/db"), null);
});
