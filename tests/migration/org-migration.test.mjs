import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const databaseUrl = process.env.TEST_DATABASE_URL ||
  "postgresql://rhema:rhema_dev_password@127.0.0.1:5432/rhema_farm_os_test?schema=public";
const parsed = new URL(databaseUrl);
if (!["localhost", "127.0.0.1"].includes(parsed.hostname)) {
  throw new Error(`Refusing to run migration tests against non-local host: ${parsed.hostname}`);
}

const baseMigrations = [
  "20261212000000_init",
  "20261212010000_stock_movement_division",
  "20261217014018_ai_governance"
];
const securityMigration = "20261217050000_ai_governance_security";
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

function applyMigration(schema, name) {
  const source = readFileSync(join(root, "prisma", "migrations", name, "migration.sql"), "utf8");
  const file = join(tempDir, `${schema}-${name}.sql`);
  // One transaction per migration: failures must not leave partial DDL/data.
  writeFileSync(file, `BEGIN;\nSET search_path TO "${schema}";\n${source}\nCOMMIT;`);
  psql(["-f", file]);
}

function sql(schema, statement) {
  return psql(["-tA", "-c", `SET search_path TO "${schema}"; ${statement}`]).trim();
}

function base(schema) {
  for (const migration of baseMigrations) applyMigration(schema, migration);
}

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), "rhema-migration-test-"));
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

test("zero organisations with no data migrates successfully", () => {
  const schema = createSchema(`migration_zero_${process.pid}`);
  base(schema);
  applyMigration(schema, securityMigration);
  assert.equal(sql(schema, 'SELECT count(*) FROM "Organisation"'), "0");
  assert.equal(sql(schema, 'SELECT count(*) FROM "Product"'), "0");
});

test("one organisation assigns unambiguous legacy rows to that organisation", () => {
  const schema = createSchema(`migration_one_${process.pid}`);
  base(schema);
  sql(schema, `
    INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'Only Org');
    INSERT INTO "User" ("id", "orgId", "name", "email", "passwordHash", "role", "updatedAt")
      VALUES ('user_a', 'org_a', 'User A', 'a@test.local', 'x', 'ADMIN', now());
    INSERT INTO "Division" ("id", "orgId", "name", "code") VALUES ('div_a', 'org_a', 'Division A', 'DA');
    INSERT INTO "Supplier" ("id", "name") VALUES ('sup_a', 'Supplier A');
    INSERT INTO "Ingredient" ("id", "name", "supplierId") VALUES ('ing_a', 'Ingredient A', 'sup_a');
    INSERT INTO "Recipe" ("id", "name", "createdById", "updatedAt") VALUES ('rec_a', 'Recipe A', 'user_a', now());
    INSERT INTO "Customer" ("id", "name", "createdById") VALUES ('cus_a', 'Customer A', 'user_a');
    INSERT INTO "Asset" ("id", "divisionId", "name", "category", "createdById", "updatedAt")
      VALUES ('asset_a', 'div_a', 'Asset A', 'EQUIPMENT', 'user_a', now());
    INSERT INTO "Product" ("id", "divisionId", "name", "price") VALUES ('prod_a', 'div_a', 'Product A', 1);
    INSERT INTO "FinishedGood" ("id", "divisionId", "name") VALUES ('fg_a', 'div_a', 'Finished A');
    INSERT INTO "FinancialAccount" ("id", "name") VALUES ('acct_a', 'Account A');
    INSERT INTO "Transaction" ("id", "accountId", "divisionId", "type", "amount", "occurredAt", "description", "recordedById")
      VALUES ('tx_a', 'acct_a', 'div_a', 'EXPENSE', 1, now(), 'Legacy expense', 'user_a');
    INSERT INTO "StockMovement" ("id", "kind", "ingredientId", "divisionId", "quantity", "recordedById")
      VALUES ('sm_a', 'INGREDIENT_IN', 'ing_a', 'div_a', 1, 'user_a');
    INSERT INTO "AuditEvent" ("id", "actorId", "action", "entityType")
      VALUES ('audit_a', 'user_a', 'legacy.event', 'Legacy');
  `);
  applyMigration(schema, securityMigration);

  for (const table of ["Supplier", "Ingredient", "Recipe", "Customer", "Asset", "Product", "FinishedGood", "Transaction", "StockMovement"]) {
    assert.equal(sql(schema, `SELECT count(*) FROM "${table}" WHERE "orgId" <> 'org_a'`), "0", table);
  }
  assert.equal(sql(schema, `SELECT count(*) FROM "AuditEvent" WHERE "orgId" <> 'org_a'`), "0");
});

test("multiple organisations abort when legacy master data cannot be mapped", () => {
  const schema = createSchema(`migration_multi_ambiguous_${process.pid}`);
  base(schema);
  sql(schema, `
    INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'Org A'), ('org_b', 'Org B');
    INSERT INTO "User" ("id", "orgId", "name", "email", "passwordHash", "role", "updatedAt")
      VALUES ('user_a', 'org_a', 'User A', 'a@test.local', 'x', 'ADMIN', now());
    INSERT INTO "Division" ("id", "orgId", "name", "code") VALUES ('div_a', 'org_a', 'Division A', 'DA');
    INSERT INTO "Supplier" ("id", "name") VALUES ('sup_unmapped', 'Unmapped Supplier');
  `);
  assert.throws(() => applyMigration(schema, securityMigration), /explicit mapping|unresolved/i);
});

test("multiple organisations migrate when every legacy row has an unambiguous organisation", () => {
  const schema = createSchema(`migration_multi_ok_${process.pid}`);
  base(schema);
  sql(schema, `
    INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'Org A'), ('org_b', 'Org B');
    INSERT INTO "User" ("id", "orgId", "name", "email", "passwordHash", "role", "updatedAt")
      VALUES ('user_a', 'org_a', 'User A', 'a@test.local', 'x', 'ADMIN', now()),
             ('user_b', 'org_b', 'User B', 'b@test.local', 'x', 'ADMIN', now());
    INSERT INTO "Division" ("id", "orgId", "name", "code")
      VALUES ('div_a', 'org_a', 'Division A', 'DA'), ('div_b', 'org_b', 'Division B', 'DB');
    INSERT INTO "Customer" ("id", "name", "createdById") VALUES ('cus_a', 'Customer A', 'user_a'), ('cus_b', 'Customer B', 'user_b');
    INSERT INTO "Recipe" ("id", "name", "createdById", "updatedAt") VALUES ('rec_a', 'Recipe A', 'user_a', now()), ('rec_b', 'Recipe B', 'user_b', now());
    INSERT INTO "Asset" ("id", "divisionId", "name", "category", "createdById", "updatedAt")
      VALUES ('asset_a', 'div_a', 'Asset A', 'EQUIPMENT', 'user_a', now()),
             ('asset_b', 'div_b', 'Asset B', 'EQUIPMENT', 'user_b', now());
    INSERT INTO "Product" ("id", "divisionId", "name", "price") VALUES ('prod_a', 'div_a', 'Product A', 1), ('prod_b', 'div_b', 'Product B', 1);
    INSERT INTO "FinishedGood" ("id", "divisionId", "name") VALUES ('fg_a', 'div_a', 'Finished A'), ('fg_b', 'div_b', 'Finished B');
    INSERT INTO "FinancialAccount" ("id", "name") VALUES ('acct_a', 'Account A'), ('acct_b', 'Account B');
    INSERT INTO "Transaction" ("id", "accountId", "divisionId", "type", "amount", "occurredAt", "description", "recordedById")
      VALUES ('tx_a', 'acct_a', 'div_a', 'EXPENSE', 1, now(), 'A', 'user_a'),
             ('tx_b', 'acct_b', 'div_b', 'EXPENSE', 1, now(), 'B', 'user_b');
    INSERT INTO "StockMovement" ("id", "kind", "finishedGoodId", "divisionId", "quantity", "recordedById")
      VALUES ('sm_a', 'FINISHED_IN', 'fg_a', 'div_a', 1, 'user_a'),
             ('sm_b', 'FINISHED_IN', 'fg_b', 'div_b', 1, 'user_b');
  `);
  applyMigration(schema, securityMigration);

  for (const [table, id, expected] of [
    ["Customer", "cus_a", "org_a"], ["Customer", "cus_b", "org_b"],
    ["Recipe", "rec_a", "org_a"], ["Recipe", "rec_b", "org_b"],
    ["Asset", "asset_a", "org_a"], ["Asset", "asset_b", "org_b"],
    ["Product", "prod_a", "org_a"], ["Product", "prod_b", "org_b"],
    ["FinishedGood", "fg_a", "org_a"], ["FinishedGood", "fg_b", "org_b"],
    ["Transaction", "tx_a", "org_a"], ["Transaction", "tx_b", "org_b"],
    ["StockMovement", "sm_a", "org_a"], ["StockMovement", "sm_b", "org_b"]
  ]) {
    assert.equal(sql(schema, `SELECT "orgId" FROM "${table}" WHERE "id" = '${id}'`), expected, `${table}/${id}`);
  }
});

function createMappingTable(schema) {
  sql(schema, `
    CREATE TABLE "_LegacyOrgMapping" (
      "tableName" TEXT NOT NULL,
      "recordId" TEXT NOT NULL,
      "orgId" TEXT NOT NULL,
      PRIMARY KEY ("tableName", "recordId")
    )
  `);
}

test("failed security migration leaves no partial schema or data", () => {
  const schema = createSchema(`migration_atomic_${process.pid}`);
  base(schema);
  sql(schema, `
    INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'Org A'), ('org_b', 'Org B');
    INSERT INTO "Supplier" ("id", "name") VALUES ('sup_1', 'One'), ('sup_2', 'Two');
  `);
  assert.throws(() => applyMigration(schema, securityMigration), /unresolved|explicit mapping/i);
  assert.equal(sql(schema, `SELECT count(*) FROM information_schema.columns WHERE table_schema = '${schema}' AND table_name = 'Supplier' AND column_name = 'orgId'`), "0");
  assert.equal(sql(schema, `SELECT count(*) FROM information_schema.tables WHERE table_schema = '${schema}' AND table_name = 'AiAccessToken'`), "0");
  assert.equal(sql(schema, `SELECT count(*) FROM "Supplier"`), "2");
});

test("explicit ownership mapping resolves ambiguous master data", () => {
  const schema = createSchema(`migration_mapped_master_${process.pid}`);
  base(schema);
  sql(schema, `
    INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'Org A'), ('org_b', 'Org B');
    INSERT INTO "Supplier" ("id", "name") VALUES ('sup_1', 'One'), ('sup_2', 'Two');
  `);
  createMappingTable(schema);
  sql(schema, `INSERT INTO "_LegacyOrgMapping" VALUES ('Supplier', 'sup_1', 'org_a'), ('Supplier', 'sup_2', 'org_b')`);
  applyMigration(schema, securityMigration);
  assert.equal(sql(schema, `SELECT "orgId" FROM "Supplier" WHERE "id" = 'sup_1'`), "org_a");
  assert.equal(sql(schema, `SELECT "orgId" FROM "Supplier" WHERE "id" = 'sup_2'`), "org_b");
  assert.equal(sql(schema, `SELECT count(*) FROM "Supplier"`), "2");
});

test("incomplete mapping aborts without partial changes", () => {
  const schema = createSchema(`migration_mapped_incomplete_${process.pid}`);
  base(schema);
  sql(schema, `
    INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'Org A'), ('org_b', 'Org B');
    INSERT INTO "Supplier" ("id", "name") VALUES ('sup_1', 'One'), ('sup_2', 'Two');
  `);
  createMappingTable(schema);
  sql(schema, `INSERT INTO "_LegacyOrgMapping" VALUES ('Supplier', 'sup_1', 'org_a')`);
  assert.throws(() => applyMigration(schema, securityMigration), /unresolved|explicit mapping/i);
  assert.equal(sql(schema, `SELECT count(*) FROM information_schema.columns WHERE table_schema = '${schema}' AND table_name = 'Supplier' AND column_name = 'orgId'`), "0");
  assert.equal(sql(schema, `SELECT count(*) FROM "Supplier"`), "2");
});

test("cross-organisation asset location aborts the ownership migration atomically", () => {
  const schema = createSchema(`migration_asset_cross_${process.pid}`);
  base(schema);
  sql(schema, `
    INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'Org A'), ('org_b', 'Org B');
    INSERT INTO "User" ("id", "orgId", "name", "email", "passwordHash", "role", "updatedAt")
      VALUES ('user_a', 'org_a', 'User A', 'a@test.local', 'x', 'ADMIN', now()),
             ('user_b', 'org_b', 'User B', 'b@test.local', 'x', 'ADMIN', now());
    INSERT INTO "Division" ("id", "orgId", "name", "code")
      VALUES ('div_a', 'org_a', 'Division A', 'DA'), ('div_b', 'org_b', 'Division B', 'DB');
    INSERT INTO "Location" ("id", "divisionId", "name") VALUES ('loc_b', 'div_b', 'Other location');
    INSERT INTO "Asset" ("id", "divisionId", "locationId", "name", "category", "createdById", "updatedAt")
      VALUES ('asset_cross', 'div_a', 'loc_b', 'Cross asset', 'EQUIPMENT', 'user_a', now());
  `);
  assert.throws(() => applyMigration(schema, securityMigration), /Asset rows cross organisations/i);
  assert.equal(sql(schema, `SELECT count(*) FROM information_schema.columns WHERE table_schema = '${schema}' AND table_name = 'Asset' AND column_name = 'orgId'`), "0");
  assert.equal(sql(schema, `SELECT count(*) FROM "Asset"`), "1");
});

  test("cross-organisation media uploader aborts the ownership migration atomically", () => {
    const schema = createSchema(`migration_media_cross_${process.pid}`);
    base(schema);
    sql(schema, `
      INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'Org A'), ('org_b', 'Org B');
      INSERT INTO "User" ("id", "orgId", "name", "email", "passwordHash", "role", "updatedAt")
        VALUES ('user_a', 'org_a', 'User A', 'a@test.local', 'x', 'ADMIN', now()),
               ('user_b', 'org_b', 'User B', 'b@test.local', 'x', 'ADMIN', now());
      INSERT INTO "Division" ("id", "orgId", "name", "code")
        VALUES ('div_a', 'org_a', 'Division A', 'DA'), ('div_b', 'org_b', 'Division B', 'DB');
      INSERT INTO "Media" ("id", "divisionId", "uploadedById", "filename", "mimeType", "size", "storageKey", "kind")
        VALUES ('media_cross', 'div_a', 'user_b', 'cross.png', 'image/png', 1, 'cross.png', 'PHOTO');
    `);
    assert.throws(() => applyMigration(schema, securityMigration), /Media rows cross organisations/i);
    assert.equal(sql(schema, `SELECT count(*) FROM information_schema.columns WHERE table_schema = '${schema}' AND table_name = 'Media' AND column_name = 'orgId'`), "0");
    assert.equal(sql(schema, `SELECT count(*) FROM "Media"`), "1");
  });

  test("explicit ownership mapping resolves a division-less asset", () => {
  const schema = createSchema(`migration_mapped_asset_${process.pid}`);
  base(schema);
  sql(schema, `
    INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'Org A'), ('org_b', 'Org B');
    INSERT INTO "Asset" ("id", "name", "category", "updatedAt") VALUES ('asset_mapped', 'Mapped', 'EQUIPMENT', now());
  `);
  createMappingTable(schema);
  sql(schema, `INSERT INTO "_LegacyOrgMapping" VALUES ('Asset', 'asset_mapped', 'org_b')`);
  applyMigration(schema, securityMigration);
  assert.equal(sql(schema, `SELECT "orgId" FROM "Asset" WHERE "id" = 'asset_mapped'`), "org_b");
});

  test("a division-less asset derives ownership from its location", () => {
    const schema = createSchema(`migration_asset_location_${process.pid}`);
    base(schema);
    sql(schema, `
      INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'Org A'), ('org_b', 'Org B');
      INSERT INTO "User" ("id", "orgId", "name", "email", "passwordHash", "role", "updatedAt")
        VALUES ('user_a', 'org_a', 'User A', 'a@test.local', 'x', 'ADMIN', now()),
               ('user_b', 'org_b', 'User B', 'b@test.local', 'x', 'ADMIN', now());
      INSERT INTO "Division" ("id", "orgId", "name", "code")
        VALUES ('div_a', 'org_a', 'Division A', 'DA'), ('div_b', 'org_b', 'Division B', 'DB');
      INSERT INTO "Location" ("id", "divisionId", "name")
        VALUES ('loc_a', 'div_a', 'Barn A'), ('loc_b', 'div_b', 'Barn B');
      INSERT INTO "Asset" ("id", "locationId", "name", "category", "updatedAt")
        VALUES ('asset_location', 'loc_a', 'Location asset', 'EQUIPMENT', now());
    `);
    applyMigration(schema, securityMigration);
    assert.equal(sql(schema, `SELECT "orgId" FROM "Asset" WHERE "id" = 'asset_location'`), "org_a");
  });

  test("cross-organisation order customer aborts the ownership migration atomically", () => {
  const schema = createSchema(`migration_order_cross_${process.pid}`);
  base(schema);
  sql(schema, `
    INSERT INTO "Organisation" ("id", "name") VALUES ('org_a', 'Org A'), ('org_b', 'Org B');
    INSERT INTO "User" ("id", "orgId", "name", "email", "passwordHash", "role", "updatedAt")
      VALUES ('user_a', 'org_a', 'User A', 'a@test.local', 'x', 'ADMIN', now()),
             ('user_b', 'org_b', 'User B', 'b@test.local', 'x', 'ADMIN', now());
    INSERT INTO "Division" ("id", "orgId", "name", "code")
      VALUES ('div_a', 'org_a', 'Division A', 'DA'), ('div_b', 'org_b', 'Division B', 'DB');
    INSERT INTO "Customer" ("id", "name", "createdById") VALUES ('cus_b', 'Customer B', 'user_b');
    INSERT INTO "Order" ("id", "orderNumber", "customerId", "divisionId", "createdById", "updatedAt")
      VALUES ('order_cross', 'ORD-CROSS', 'cus_b', 'div_a', 'user_a', now());
  `);
  assert.throws(() => applyMigration(schema, securityMigration), /Order rows cross organisations/i);
  assert.equal(sql(schema, `SELECT count(*) FROM "Order"`), "1");
  assert.equal(sql(schema, `SELECT count(*) FROM information_schema.columns WHERE table_schema = '${schema}' AND table_name = 'Product' AND column_name = 'orgId'`), "0");
});
