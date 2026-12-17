import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const databaseUrl = process.env.TEST_DATABASE_URL ||
  "postgresql://rhema:rhema_dev_password@127.0.0.1:5432/rhema_farm_os_test?schema=public";
const parsed = new URL(databaseUrl);
if (!["localhost", "127.0.0.1"].includes(parsed.hostname)) {
  throw new Error(`Refusing to run mapping tests against non-local host: ${parsed.hostname}`);
}

const baseMigrations = [
  "20261212000000_init",
  "20261212010000_stock_movement_division",
  "20261217014018_ai_governance"
];
const securityMigration = "20261217050000_ai_governance_security";
const orgMigration = "20261217060000_org_ownership";
const schemas = [];
let tempDir;

function psql(args, input) {
  return execFileSync("psql", ["-X", "-v", "ON_ERROR_STOP=1", "-q", ...args], {
    cwd: root,
    env: {
      ...process.env,
      PGHOST: parsed.hostname,
      PGPORT: parsed.port || "5432",
      PGUSER: decodeURIComponent(parsed.username),
      PGPASSWORD: decodeURIComponent(parsed.password),
      PGDATABASE: parsed.pathname.replace(/^\//, "")
    },
    input,
    encoding: "utf8"
  });
}

function createSchema(name) {
  schemas.push(name);
  psql(["-c", `CREATE SCHEMA "${name}"`]);
  return name;
}

function sql(schema, statement) {
  return psql(["-tA", "-c", `SET search_path TO "${schema}"; ${statement}`]).trim();
}

function applyMigration(schema, name) {
  const source = readFileSync(join(root, "prisma", "migrations", name, "migration.sql"), "utf8");
  const file = join(tempDir, `${schema}-${name}.sql`);
  writeFileSync(file, `BEGIN;\nSET search_path TO "${schema}";\n${source}\nCOMMIT;`);
  psql(["-f", file]);
}

function base(schema) {
  for (const migration of baseMigrations) applyMigration(schema, migration);
}

function mappingFile(name, mappings) {
  const file = join(tempDir, `${name}.json`);
  writeFileSync(file, JSON.stringify({ mappings }));
  return file;
}

function runCommand(schema, file, extra = []) {
  return spawnSync("node", ["--import", "tsx", "scripts/reconcile-legacy-ownership.ts", "--file", file, ...extra], {
    cwd: root,
    env: {
      ...process.env,
      DATABASE_URL: `${databaseUrl.split("?")[0]}?schema=${schema}`
    },
    encoding: "utf8"
  });
}

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), "rhema-mapping-test-"));
});

after(() => {
  for (const schema of schemas) {
    try {
      psql(["-c", `DROP SCHEMA IF EXISTS "${schema}" CASCADE`]);
    } catch {
      /* best effort cleanup */
    }
  }
  rmSync(tempDir, { recursive: true, force: true });
});

test("missing mapping is blocked", () => {
  const schema = createSchema(`mapping_missing_${process.pid}`);
  base(schema);
  sql(schema, `
    INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'A'), ('org_b', 'B');
    INSERT INTO "Supplier" ("id", "name") VALUES ('sup_1', 'One');
  `);
  const result = runCommand(schema, mappingFile("missing", []));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /unresolved ownership/);
  assert.match(result.stdout, /sup_1/);
});

test("incomplete mapping is blocked", () => {
  const schema = createSchema(`mapping_incomplete_${process.pid}`);
  base(schema);
  sql(schema, `
    INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'A'), ('org_b', 'B');
    INSERT INTO "Supplier" ("id", "name") VALUES ('sup_1', 'One'), ('sup_2', 'Two');
  `);
  const result = runCommand(
    schema,
    mappingFile("incomplete", [{ table: "Supplier", id: "sup_1", orgId: "org_a" }])
  );
  assert.equal(result.status, 1);
  assert.match(result.stdout, /sup_2/);
});

test("invalid organisation and duplicate mappings are rejected", () => {
  const schema = createSchema(`mapping_invalid_${process.pid}`);
  base(schema);
  sql(schema, `
    INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'A'), ('org_b', 'B');
    INSERT INTO "Supplier" ("id", "name") VALUES ('sup_1', 'One');
  `);
  const invalid = runCommand(
    schema,
    mappingFile("invalid", [{ table: "Supplier", id: "sup_1", orgId: "org_missing" }])
  );
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /does not exist/);

  const duplicate = runCommand(
    schema,
    mappingFile("duplicate", [
      { table: "Supplier", id: "sup_1", orgId: "org_a" },
      { table: "Supplier", id: "sup_1", orgId: "org_b" }
    ])
  );
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, /Duplicate mapping/);
});

test("conflicting existing mapping is rejected", () => {
  const schema = createSchema(`mapping_conflict_${process.pid}`);
  base(schema);
  sql(schema, `
    INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'A'), ('org_b', 'B');
    INSERT INTO "Supplier" ("id", "name") VALUES ('sup_1', 'One');
    CREATE TABLE "_LegacyOrgMapping" (
      "tableName" TEXT NOT NULL, "recordId" TEXT NOT NULL, "orgId" TEXT NOT NULL,
      PRIMARY KEY ("tableName", "recordId")
    );
    INSERT INTO "_LegacyOrgMapping" VALUES ('Supplier', 'sup_1', 'org_a');
  `);
  const result = runCommand(
    schema,
    mappingFile("conflict", [{ table: "Supplier", id: "sup_1", orgId: "org_b" }])
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Conflicting mapping/);
});

test("cross-organisation asset relation is blocked", () => {
  const schema = createSchema(`mapping_cross_asset_${process.pid}`);
  base(schema);
  sql(schema, `
    INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'A'), ('org_b', 'B');
    INSERT INTO "User" ("id", "orgId", "name", "email", "passwordHash", "role", "updatedAt")
      VALUES ('user_a', 'org_a', 'A', 'a@test.local', 'x', 'ADMIN', now());
    INSERT INTO "Division" ("id", "orgId", "name", "code")
      VALUES ('div_a', 'org_a', 'A', 'DA'), ('div_b', 'org_b', 'B', 'DB');
    INSERT INTO "Location" ("id", "divisionId", "name") VALUES ('loc_b', 'div_b', 'Other');
    INSERT INTO "Asset" ("id", "divisionId", "locationId", "name", "category", "createdById", "updatedAt")
      VALUES ('asset_cross', 'div_a', 'loc_b', 'Cross', 'EQUIPMENT', 'user_a', now());
  `);
  const result = runCommand(
    schema,
    mappingFile("cross-asset", [{ table: "Asset", id: "asset_cross", orgId: "org_a" }])
  );
  assert.equal(result.status, 1);
  assert.match(result.stdout, /conflicting ownership|Asset/);
});

test("complete mapping is applied and the migrations succeed", () => {
  const schema = createSchema(`mapping_complete_${process.pid}`);
  base(schema);
  sql(schema, `
    INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'A'), ('org_b', 'B');
    INSERT INTO "Supplier" ("id", "name") VALUES ('sup_1', 'One'), ('sup_2', 'Two');
  `);
  const result = runCommand(
    schema,
    mappingFile("complete", [
      { table: "Supplier", id: "sup_1", orgId: "org_a" },
      { table: "Supplier", id: "sup_2", orgId: "org_b" }
    ]),
    ["--apply"]
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /"status": "ok"/);
  assert.equal(sql(schema, `SELECT "orgId" FROM "_LegacyOrgMapping" WHERE "recordId" = 'sup_2'`), "org_b");
  applyMigration(schema, securityMigration);
  applyMigration(schema, orgMigration);
  assert.equal(sql(schema, `SELECT "orgId" FROM "Supplier" WHERE "id" = 'sup_1'`), "org_a");
  assert.equal(sql(schema, `SELECT "orgId" FROM "Supplier" WHERE "id" = 'sup_2'`), "org_b");
});
