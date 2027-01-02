import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  ABSENT_REVISION,
  REVISION_ENV_VARS,
  resolveRevisionIdentity
} from "../../src/lib/integration/arkadia/revision";
import {
  VERSION_SCHEMA,
  buildVersionReport
} from "../../src/lib/integration/arkadia/version-report";
import { ARKADIA_PRODUCT_ID } from "../../src/lib/integration/arkadia/contract";

/**
 * Guards for the parts that need a Next.js runtime to import: the route body's
 * transport properties, and the CI step that is the only place the probe is
 * exercised over real HTTP.
 *
 * A probe that exists and is never requested is the same defect class this
 * programme has recorded before: the surface is written, nothing runs it, and
 * every "the deployment can name its revision" claim stays unmeasured.
 */

const root = process.cwd();
const read = (relative: string) => readFileSync(path.join(root, relative), "utf8");

const identity = (values: Record<string, string | undefined>) =>
  resolveRevisionIdentity((name) => values[name]);

describe("the version report is a report, not a claim", () => {
  test("it carries the versioned schema and the contract's product id", () => {
    const report = buildVersionReport(identity({ RENDER_GIT_COMMIT: "c49f6e6dd1e72d6aa4fa59670efc06942353ed4e" }));
    assert.equal(report.schema, VERSION_SCHEMA);
    assert.equal(report.product_id, ARKADIA_PRODUCT_ID);
    assert.equal(report.service, "rhema-farm-os");
    assert.equal(report.read_only, true);
  });

  test("it states in the payload that a revision is not acceptance", () => {
    const report = buildVersionReport(identity({}));
    assert.match(report.verification_note, /not proof of correct application behaviour/);
    assert.match(report.verification_note, /not deployment acceptance/);
  });

  test("NEGATIVE CONTROL: an unconfigured process reports absence, not a revision", () => {
    const report = buildVersionReport(identity({}));
    assert.equal(report.source_revision, ABSENT_REVISION);
    assert.equal(report.metadata_present, false);
    assert.equal(report.revision_source, null);
  });

  test("NEGATIVE CONTROL: the payload publishes no variable outside the revision allowlist", () => {
    const report = buildVersionReport(identity({}));
    assert.deepEqual(
      Object.keys(report).sort(),
      [
        "metadata_present",
        "product_id",
        "read_only",
        "revision_conflict",
        "revision_source",
        "revision_sources",
        "schema",
        "service",
        "source_revision",
        "verification_note"
      ].sort(),
      "an added field is a disclosure decision, not a convenience"
    );
    for (const name of Object.keys(report.revision_sources)) {
      assert.ok(
        (REVISION_ENV_VARS as readonly string[]).includes(name),
        `${name} must be part of the declared allowlist`
      );
    }
  });
});

describe("the route is read-only, database-free and always answers", () => {
  const source = read("src/app/api/version/route.ts");

  test("it exports GET and no write verb", () => {
    assert.match(source, /export async function GET\b/);
    for (const verb of ["POST", "PUT", "PATCH", "DELETE"]) {
      assert.doesNotMatch(source, new RegExp(`export async function ${verb}\\b`));
    }
  });

  test("it does not read the database, so a degraded app can still answer", () => {
    assert.doesNotMatch(source, /prisma/i);
    assert.doesNotMatch(source, /@\/lib\/db/);
  });

  test("it is never cached and never indexed", () => {
    assert.match(source, /no-store/);
    assert.match(source, /noindex/);
  });

  test("absence is a 200 report, not an outage", () => {
    assert.doesNotMatch(source, /\bstatus:\s*50[0-9]/);
    assert.doesNotMatch(source, /\bstatus:\s*4[0-9][0-9]/);
    assert.match(source, /status:\s*200/);
    assert.match(source, /force-dynamic/);
  });

  test("the body comes from the pure report builder, not from hand-rolled JSON in the route", () => {
    assert.match(source, /buildVersionReport\(/);
    assert.doesNotMatch(source, /source_revision:/);
  });
});

describe("CI executes the probe against a running server", () => {
  const workflow = read(".github/workflows/ci.yml");

  test("a step serves the built artefact and requests /api/version over HTTP", () => {
    assert.match(workflow, /\/api\/version/, "the workflow must name the probe it verifies");
    assert.match(workflow, /npm start/, "the probe must be served by a real server");
    assert.match(workflow, /curl/, "the probe must be requested over HTTP, not imported");
  });

  test("the served probe is given the commit the artefact was built from", () => {
    // Either binding form is acceptable — a step-level `env:` mapping or a shell
    // `export` — because the assertion is that the commit reaches the *server
    // process*, not that it is written one particular way. A step-level `env:`
    // would also apply to the absence run, so `export` is used; the guard must not
    // demand a form the workflow cannot correctly use.
    assert.match(
      workflow,
      /RENDER_GIT_COMMIT["']?\s*[:=]\s*"?\$\{\{\s*github\.sha\s*\}\}/,
      "the probe must be exercised with the variable a real deployment injects"
    );
  });

  test("the probe runs after the build, because a probe cannot name an unbuilt artefact", () => {
    const build = workflow.indexOf("npm run build");
    const probe = workflow.indexOf("/api/version");
    assert.notEqual(build, -1, "CI must build the application");
    assert.notEqual(probe, -1, "CI must run the probe");
    assert.ok(build < probe, "the build must precede the probe");
  });

  test("NEGATIVE CONTROL: a workflow that merely names the probe without requesting it fails this guard", () => {
    const mentionOnly = workflow.replace(/curl -[^\n]*\/api\/version/g, 'echo "/api/version"');
    assert.notEqual(mentionOnly, workflow, "the control must actually mutate the workflow text");
    assert.doesNotMatch(mentionOnly, /curl/);
  });

  test("the two probe runs use distinct ports, so a stale server cannot answer the second", () => {
    // Measured defect: `npm start` spawns a child, so killing the npm wrapper left
    // the first server alive. The second run then reached the *first* process and
    // reported absence where a revision was expected — a control that could not
    // tell "the env var did not arrive" from "you are talking to the old server".
    const ports = [...workflow.matchAll(/serve\s+(\d{4,5})\b/g)].map((match) => match[1]);
    assert.equal(ports.length, 2, "the step must start exactly two servers");
    assert.notEqual(ports[0], ports[1], "the absence run and the revision run must not share a port");
  });

  test("readiness checks the server process, not only that something answers the port", () => {
    assert.match(
      workflow,
      /kill -0 "\$\{SERVER_PID\}"|kill -0 \$\{?SERVER_PID\}?/,
      "a foreign process answering the port must not be mistaken for a healthy server"
    );
  });
});
