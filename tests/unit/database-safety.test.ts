import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assertSafeDatabaseUrl,
  inspectDatabaseUrl,
  resetTestDatabase,
  UnsafeDatabaseError,
} from "../../src/lib/db/safety.mjs";

const LOCAL = "postgresql://rhema:secret@127.0.0.1:5432/rhema_farm_os_test?schema=public";
const LOCAL_ADMIN = "postgresql://rhema:secret@127.0.0.1:5432/postgres";

/** The shape of the database the execution platform injects into this project. */
const PLATFORM_INJECTED =
  "postgresql://user:secret@ep-example-1-pooler.eu-central-1.aws.neon.tech/personal_writer";
const REMOTE_FARM =
  "postgresql://user:secret@db.example.internal:5432/rhema_farm_os?schema=public";

test("a local Farm OS test database is accepted", () => {
  const target = assertSafeDatabaseUrl(LOCAL, {});
  assert.equal(target.host, "127.0.0.1");
  assert.equal(target.databaseName, "rhema_farm_os_test");
  assert.equal(target.isLocal, true);
});

test("the local PostgreSQL admin database is accepted, because it is loopback", () => {
  assert.equal(assertSafeDatabaseUrl(LOCAL_ADMIN, {}).databaseName, "postgres");
});

test("a non-loopback host is refused by default", () => {
  assert.throws(
    () => assertSafeDatabaseUrl(REMOTE_FARM, {}),
    (error) =>
      error instanceof UnsafeDatabaseError && /non-loopback database host/.test(error.message),
  );
});

test("the platform-injected unrelated database is refused", () => {
  assert.throws(
    () => assertSafeDatabaseUrl(PLATFORM_INJECTED, {}),
    (error) => error instanceof UnsafeDatabaseError && /known foreign database/.test(error.message),
  );
});

test("a foreign database name is refused even when it resolves to loopback", () => {
  const tunnelled = "postgresql://user:secret@127.0.0.1:5432/personal_writer";
  assert.throws(
    () => assertSafeDatabaseUrl(tunnelled, {}),
    (error) => error instanceof UnsafeDatabaseError && /known foreign database/.test(error.message),
  );
});

test("every known foreign database family is refused", () => {
  for (const name of ["personal_writer", "arkadia", "church_media_os"]) {
    assert.throws(
      () => assertSafeDatabaseUrl(`postgresql://u:p@127.0.0.1:5432/${name}`, {}),
      UnsafeDatabaseError,
      `${name} must be refused`,
    );
  }
});

test("the Arkadia connection string is refused even when it is otherwise safe", () => {
  const url = "postgresql://u:p@127.0.0.1:5432/rhema_farm_os_test";
  assert.throws(
    () => assertSafeDatabaseUrl(url, { ARKADIA_DATABASE_URL: url }),
    (error) => error instanceof UnsafeDatabaseError && /Arkadia DATABASE_URL/.test(error.message),
  );
});

test("a remote host is accepted only when that exact host is named", () => {
  const env = { RHEMA_FARM_OS_ALLOWED_REMOTE_HOSTS: "db.example.internal" };
  assert.equal(assertSafeDatabaseUrl(REMOTE_FARM, env).host, "db.example.internal");
});

test("naming a different host does not authorise this one", () => {
  const env = { RHEMA_FARM_OS_ALLOWED_REMOTE_HOSTS: "other.example.internal" };
  assert.throws(() => assertSafeDatabaseUrl(REMOTE_FARM, env), UnsafeDatabaseError);
});

test("an allowed remote host does not also authorise a foreign database name", () => {
  const env = { RHEMA_FARM_OS_ALLOWED_REMOTE_HOSTS: "ep-example-1-pooler.eu-central-1.aws.neon.tech" };
  assert.throws(() => assertSafeDatabaseUrl(PLATFORM_INJECTED, env), UnsafeDatabaseError);
});

test("a missing URL is refused rather than defaulted", () => {
  // The first parameter defaults to `process.env.DATABASE_URL`, so "missing" has
  // to mean missing from the environment too. Without this the assertion only
  // holds when the ambient URL is itself refused, and it inverts on a developer
  // machine or in CI where `DATABASE_URL` names a permitted local database.
  const ambient = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    for (const raw of [undefined, "", "   "]) {
      assert.throws(() => assertSafeDatabaseUrl(raw, {}), UnsafeDatabaseError);
    }
  } finally {
    if (ambient === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = ambient;
  }
});

test("a non-PostgreSQL protocol is refused", () => {
  assert.throws(
    () => assertSafeDatabaseUrl("mysql://u:p@127.0.0.1:3306/rhema", {}),
    (error) => error instanceof UnsafeDatabaseError && /protocol/.test(error.message),
  );
});

test("a malformed URL is refused", () => {
  assert.throws(() => assertSafeDatabaseUrl("not a url", {}), UnsafeDatabaseError);
});

test("inspection reports facts without connecting", () => {
  const target = inspectDatabaseUrl(PLATFORM_INJECTED, {});
  assert.deepEqual(target, {
    host: "ep-example-1-pooler.eu-central-1.aws.neon.tech",
    databaseName: "personal_writer",
    isLocal: false,
    explicitlyAllowed: false,
  });
});

test("the reset helper refuses an unsafe target before running any command", () => {
  let invoked = false;
  assert.throws(
    () =>
      resetTestDatabase(PLATFORM_INJECTED, {
        execFileSync: () => {
          invoked = true;
        },
      }),
    UnsafeDatabaseError,
  );
  assert.equal(invoked, false, "no command may run once the target is refused");
});

test("the reset helper binds the validated URL instead of the inherited environment", () => {
  const observations: Array<{ args: readonly string[]; url: string | undefined }> = [];
  const previous = process.env.DATABASE_URL;
  process.env.DATABASE_URL = PLATFORM_INJECTED;
  try {
    resetTestDatabase(LOCAL, {
      execFileSync: (_command: string, args: readonly string[], options: { env: Record<string, string | undefined> }) => {
        observations.push({ args, url: options.env.DATABASE_URL });
      },
    });
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previous;
  }

  const observed = observations[0];
  assert.ok(observed, "the reset must run once for a safe target");
  assert.deepEqual(observed.args, [
    "prisma",
    "migrate",
    "reset",
    "--force",
    "--skip-generate",
    "--skip-seed",
  ]);
  assert.equal(observed.url, LOCAL, "the child must receive the validated URL, not the ambient one");
});
