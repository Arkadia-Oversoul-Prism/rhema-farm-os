import test from "node:test";
import assert from "node:assert/strict";
import {
  PRODUCTION_NEON_HOST,
  shouldRunProductionMigrations,
  validateProductionMigrationUrl,
} from "../../scripts/production-migrations.mjs";

const validUrl = `postgresql://rhema_migrator:example-secret@${PRODUCTION_NEON_HOST}/rhema_farm_os?sslmode=require`;

test("production migration runner is enabled only for Vercel production", () => {
  assert.equal(shouldRunProductionMigrations({ VERCEL_ENV: "production" }), true);
  assert.equal(shouldRunProductionMigrations({ VERCEL_ENV: "preview" }), false);
  assert.equal(shouldRunProductionMigrations({}), false);
});

test("accepts the dedicated migration role on the direct production database", () => {
  const parsed = validateProductionMigrationUrl(validUrl);
  assert.equal(parsed.hostname, PRODUCTION_NEON_HOST);
  assert.equal(parsed.pathname, "/rhema_farm_os");
  assert.equal(decodeURIComponent(parsed.username), "rhema_migrator");
});

test("rejects missing migration credentials", () => {
  assert.throws(() => validateProductionMigrationUrl(""), /required/);
});

test("rejects pooled Neon connections", () => {
  const pooled = validUrl.replace(PRODUCTION_NEON_HOST, PRODUCTION_NEON_HOST.replace(".c-", "-pooler.c-"));
  assert.throws(() => validateProductionMigrationUrl(pooled), /direct production Neon endpoint/);
});

test("rejects a non-production database host", () => {
  assert.throws(
    () => validateProductionMigrationUrl(validUrl.replace(PRODUCTION_NEON_HOST, "localhost")),
    /approved direct production Neon endpoint/,
  );
});

test("rejects application and owner roles", () => {
  const appRole = validUrl.replace("rhema_migrator", "rhema_app");
  assert.throws(() => validateProductionMigrationUrl(appRole), /dedicated rhema_migrator role/);
});

test("rejects a different database name", () => {
  assert.throws(
    () => validateProductionMigrationUrl(validUrl.replace("/rhema_farm_os?", "/postgres?")),
    /database name is not rhema_farm_os/,
  );
});
