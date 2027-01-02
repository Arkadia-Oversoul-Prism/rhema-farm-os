/**
 * Assert that a *running* Farm OS answers the revision probe truthfully.
 *
 * Usage:
 *   APP_URL=http://127.0.0.1:3000 EXPECTED_REVISION=<sha> \
 *     node scripts/verify-revision-probe.mjs
 *   APP_URL=http://127.0.0.1:3000 node scripts/verify-revision-probe.mjs --expect-absent
 *
 * The point of driving a real server is that an import-level test cannot show the
 * route is mounted, that `next start` serves it, or that the headers a deployment
 * sends are the ones this contract promises. A hand-rolled "the function returns
 * an object" check proves none of that.
 *
 * Exit status is the verdict: `0` when the probe reported what was expected, `1`
 * when it did not (the reason is printed), `2` when the invocation is unusable.
 */
const APP_URL = (process.env.APP_URL ?? "").replace(/\/+$/, "");
const EXPECTED = (process.env.EXPECTED_REVISION ?? "").trim().toLowerCase();
const EXPECT_ABSENT = process.argv.includes("--expect-absent");
const SCHEMA = "arkadia.product.version/v1";
const ABSENT_REVISION = "unknown";

function fail(reason) {
  console.error(`[revision-probe] FAIL: ${reason}`);
  process.exit(1);
}

if (!APP_URL) {
  console.error("[revision-probe] APP_URL is required.");
  process.exit(2);
}
if (!EXPECT_ABSENT && !EXPECTED) {
  console.error("[revision-probe] EXPECTED_REVISION is required unless --expect-absent is given.");
  process.exit(2);
}

let response;
try {
  response = await fetch(`${APP_URL}/api/version`, { headers: { accept: "application/json" } });
} catch (error) {
  fail(`the probe could not be reached at ${APP_URL}/api/version: ${error.message}`);
}

if (response.status !== 200) {
  fail(`the probe must answer 200 even when it has no revision; received ${response.status}`);
}

const cacheControl = response.headers.get("cache-control") ?? "";
if (!/no-store/.test(cacheControl)) {
  fail(`the probe must not be cached; received cache-control: ${cacheControl || "<absent>"}`);
}

const identity = await response.json();

if (identity.schema !== SCHEMA) {
  fail(`unexpected schema ${identity.schema}; a consumer that does not recognise it must not guess`);
}
if (identity.read_only !== true) {
  fail("the probe must declare itself read-only");
}
if (identity.product_id !== "rhema-farm-os") {
  fail(`the probe reported product_id ${identity.product_id}, which the platform catalogue does not key on`);
}

if (EXPECT_ABSENT) {
  if (identity.metadata_present !== false || identity.source_revision !== ABSENT_REVISION) {
    fail(
      `with no revision configured the probe must report absence; received ` +
        `metadata_present=${identity.metadata_present} source_revision=${identity.source_revision}`
    );
  }
  console.log(`[revision-probe] OK — absence reported as ${ABSENT_REVISION}, metadata_present=false`);
  process.exit(0);
}

if (identity.metadata_present !== true) {
  fail(
    `a served artefact must name its commit; received metadata_present=${identity.metadata_present} ` +
      `source_revision=${identity.source_revision} revision_source=${identity.revision_source}`
  );
}
if (identity.source_revision !== EXPECTED) {
  fail(
    `the probe reported ${identity.source_revision} but the artefact was built from ${EXPECTED}; ` +
      `the deployment would not be identifiable`
  );
}
if (identity.revision_source !== "RENDER_GIT_COMMIT") {
  fail(`expected RENDER_GIT_COMMIT to be the resolved source, received ${identity.revision_source}`);
}
if (identity.revision_conflict !== false) {
  fail("one revision source was configured, so a conflict must not be reported");
}

console.log(
  `[revision-probe] OK — ${identity.source_revision} via ${identity.revision_source} ` +
    `(schema ${identity.schema})`
);
