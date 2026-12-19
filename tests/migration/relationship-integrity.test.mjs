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
  throw new Error(`Refusing to run relationship tests against non-local host: ${parsed.hostname}`);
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

function twoDivisions(schema, { secondOrg = false } = {}) {
  const otherOrg = secondOrg ? `INSERT INTO "Organisation" ("id","name") VALUES ('org_b','Org B');` : "";
  const otherUser = secondOrg
    ? `INSERT INTO "User" ("id","orgId","name","email","passwordHash","role","updatedAt") VALUES ('user_b','org_b','B','b@test.local','x','ADMIN',now());`
    : "";
  const otherDivision = secondOrg
    ? `INSERT INTO "Division" ("id","orgId","name","code") VALUES ('div_c','org_b','Division C','DC');`
    : "";
  sql(schema, `
    INSERT INTO "Organisation" ("id","name") VALUES ('org_a','Org A');
    ${otherOrg}
    INSERT INTO "User" ("id","orgId","name","email","passwordHash","role","updatedAt")
      VALUES ('user_a','org_a','A','a@test.local','x','ADMIN',now());
    ${otherUser}
    INSERT INTO "Division" ("id","orgId","name","code")
      VALUES ('div_a','org_a','Division A','DA'), ('div_b','org_a','Division B','DB');
    ${otherDivision}
  `);
}

function assertMigrationRejected(schema, pattern) {
  assert.throws(() => applyMigration(schema, securityMigration), pattern);
  assert.equal(
    sql(schema, `SELECT count(*) FROM information_schema.columns WHERE table_schema = '${schema}' AND table_name = 'Product' AND column_name = 'orgId'`),
    "0",
    "a rejected migration must roll back every ownership column"
  );
}

before(() => {
  tempDir = mkdtempSync(join(tmpdir(), "rhema-relationship-test-"));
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

test("migration rejects a cross-division FinishedGood -> Product relationship", () => {
  const schema = createSchema(`relationship_finished_product_${process.pid}`);
  base(schema);
  twoDivisions(schema);
  sql(schema, `
    INSERT INTO "Product" ("id","divisionId","name","price") VALUES ('product_b','div_b','Secret product',100);
    INSERT INTO "FinishedGood" ("id","name","unit","divisionId","productId") VALUES ('fg_a','Good A','kg','div_a','product_b');
  `);
  assertMigrationRejected(schema, /FinishedGood.*product|finished-good.*product/i);
});

test("migration rejects a cross-division OrderItem -> Animal relationship", () => {
  const schema = createSchema(`relationship_order_animal_${process.pid}`);
  base(schema);
  twoDivisions(schema);
  sql(schema, `
    INSERT INTO "Customer" ("id","name") VALUES ('cust_a','Customer A');
    INSERT INTO "Order" ("id","orderNumber","customerId","divisionId","createdById","updatedAt")
      VALUES ('order_a','ORD-A','cust_a','div_a','user_a',now());
    INSERT INTO "Animal" ("id","divisionId","species","tag","updatedAt") VALUES ('animal_b','div_b','DOG','B-1',now());
    INSERT INTO "OrderItem" ("id","orderId","animalId","description","quantity","unitPrice","lineTotal")
      VALUES ('oi_a','order_a','animal_b','Secret animal',1,1,1);
  `);
  assertMigrationRejected(schema, /OrderItem.*animal|order item.*animal/i);
});

test("migration rejects a cross-division StockMovement -> FinishedGood relationship", () => {
  const schema = createSchema(`relationship_movement_good_${process.pid}`);
  base(schema);
  twoDivisions(schema);
  sql(schema, `
    INSERT INTO "FinishedGood" ("id","name","unit","divisionId") VALUES ('fg_b','Good B','kg','div_b');
    INSERT INTO "StockMovement" ("id","kind","finishedGoodId","divisionId","quantity","unit","recordedById")
      VALUES ('sm_a','FINISHED_IN','fg_b','div_a',5,'kg','user_a');
  `);
  assertMigrationRejected(schema, /StockMovement.*finished-good|stock-movement.*finished-good/i);
});

test("migration rejects a cross-division DailyReport -> Location relationship", () => {
  const schema = createSchema(`relationship_report_location_${process.pid}`);
  base(schema);
  twoDivisions(schema);
  sql(schema, `
    INSERT INTO "Location" ("id","divisionId","name") VALUES ('loc_b','div_b','Secret location');
    INSERT INTO "DailyReport" ("id","divisionId","locationId","authorId","reportDate","notes")
      VALUES ('report_a','div_a','loc_b','user_a',now(),'A');
  `);
  assertMigrationRejected(schema, /DailyReport.*location|report.*location/i);
});

test("migration rejects a cross-organisation DailyReport -> Media join", () => {
  const schema = createSchema(`relationship_report_media_${process.pid}`);
  base(schema);
  twoDivisions(schema, { secondOrg: true });
  sql(schema, `
    INSERT INTO "Media" ("id","filename","mimeType","size","storageKey","divisionId","uploadedById")
      VALUES ('media_b','b.jpg','image/jpeg',10,'key_b','div_c','user_b');
    INSERT INTO "DailyReport" ("id","divisionId","authorId","reportDate","notes")
      VALUES ('report_a','div_a','user_a',now(),'A');
    INSERT INTO "_DailyReportToMedia" ("A","B") VALUES ('report_a','media_b');
  `);
  assertMigrationRejected(schema, /DailyReport.*Media|report.*media|media.*report/i);
});

test("migration rejects a cross-organisation Transaction -> Media join", () => {
  const schema = createSchema(`relationship_transaction_media_${process.pid}`);
  base(schema);
  twoDivisions(schema, { secondOrg: true });
  sql(schema, `
    INSERT INTO "FinancialAccount" ("id","name","kind") VALUES ('acct_a','Business','BUSINESS');
    INSERT INTO "Media" ("id","filename","mimeType","size","storageKey","divisionId","uploadedById")
      VALUES ('media_b','b.jpg','image/jpeg',10,'key_b','div_c','user_b');
    INSERT INTO "Transaction" ("id","accountId","divisionId","type","amount","occurredAt","description","recordedById")
      VALUES ('tx_a','acct_a','div_a','INCOME',100,now(),'Sale','user_a');
    INSERT INTO "_MediaToTransaction" ("A","B") VALUES ('media_b','tx_a');
  `);
  assertMigrationRejected(schema, /Transaction.*Media|transaction.*media|media.*transaction/i);
});

test("migration accepts valid organisation-wide and division-consistent historical rows", () => {
  const schema = createSchema(`relationship_valid_${process.pid}`);
  base(schema);
  twoDivisions(schema);
  sql(schema, `
    INSERT INTO "Location" ("id","divisionId","name") VALUES ('loc_a','div_a','Main');
    INSERT INTO "Product" ("id","divisionId","name","price") VALUES ('product_a','div_a','Product A',100);
    INSERT INTO "FinishedGood" ("id","name","unit","divisionId","productId") VALUES ('fg_a','Good A','kg','div_a','product_a');
    INSERT INTO "StockMovement" ("id","kind","finishedGoodId","divisionId","quantity","unit","recordedById")
      VALUES ('sm_null','FINISHED_IN','fg_a',NULL,5,'kg','user_a');
    INSERT INTO "Asset" ("id","divisionId","locationId","name","category","createdById","updatedAt")
      VALUES ('asset_a',NULL,'loc_a','Shared pump','EQUIPMENT','user_a',now());
    INSERT INTO "DailyReport" ("id","divisionId","locationId","authorId","reportDate","notes")
      VALUES ('report_a','div_a','loc_a','user_a',now(),'A');
  `);
  applyMigration(schema, securityMigration);
  assert.equal(sql(schema, `SELECT "orgId" FROM "FinishedGood" WHERE id = 'fg_a'`), "org_a");
  assert.equal(sql(schema, `SELECT "orgId" FROM "StockMovement" WHERE id = 'sm_null'`), "org_a");
  assert.equal(sql(schema, `SELECT "orgId" FROM "Asset" WHERE id = 'asset_a'`), "org_a");
});

test("migration rejects a cross-division Animal -> Location relationship", () => {
  const schema = createSchema(`relationship_animal_location_${process.pid}`);
  base(schema);
  twoDivisions(schema);
  sql(schema, `
    INSERT INTO "Location" ("id","divisionId","name") VALUES ('loc_b','div_b','Secret location');
    INSERT INTO "Animal" ("id","divisionId","locationId","species","tag","updatedAt")
      VALUES ('animal_a','div_a','loc_b','DOG','A-1',now());
  `);
  assertMigrationRejected(schema, /Animal rows reference a location/i);
});

test("migration rejects a cross-division Animal parent relationship", () => {
  const schema = createSchema(`relationship_animal_parent_${process.pid}`);
  base(schema);
  twoDivisions(schema);
  sql(schema, `
    INSERT INTO "Animal" ("id","divisionId","species","tag","updatedAt") VALUES ('dam_b','div_b','DOG','D-B',now());
    INSERT INTO "Animal" ("id","divisionId","species","tag","damId","updatedAt")
      VALUES ('animal_a','div_a','DOG','A-1','dam_b',now());
  `);
  assertMigrationRejected(schema, /Animal rows reference a location, dam, sire or litter/i);
});

test("migration rejects a cross-division Transaction -> Order relationship", () => {
  const schema = createSchema(`relationship_transaction_order_${process.pid}`);
  base(schema);
  twoDivisions(schema);
  sql(schema, `
    INSERT INTO "FinancialAccount" ("id","name","kind") VALUES ('acct_a','Business','BUSINESS');
    INSERT INTO "Customer" ("id","name") VALUES ('cust_a','Customer A');
    INSERT INTO "Order" ("id","orderNumber","customerId","divisionId","createdById","updatedAt")
      VALUES ('order_a','ORD-A','cust_a','div_a','user_a',now());
    INSERT INTO "Transaction" ("id","accountId","divisionId","type","amount","occurredAt","description","recordedById","orderId")
      VALUES ('tx_b','acct_a','div_b','INCOME',100,now(),'Sale','user_a','order_a');
  `);
  assertMigrationRejected(schema, /Transaction rows reference an order in another division/i);
});

test("migration rejects a cross-division AquacultureObservation -> Cycle relationship", () => {
  const schema = createSchema(`relationship_aqua_observation_${process.pid}`);
  base(schema);
  twoDivisions(schema);
  sql(schema, `
    INSERT INTO "AquacultureUnit" ("id","divisionId","name","type") VALUES
      ('unit_a','div_a','Unit A','POND'), ('unit_b','div_b','Unit B','POND');
    INSERT INTO "AquacultureCycle" ("id","unitId","name","startedAt") VALUES ('cycle_b','unit_b','Cycle B',now());
    INSERT INTO "AquacultureObservation" ("id","unitId","cycleId","kind","observedAt","recordedById")
      VALUES ('obs_a','unit_a','cycle_b','WATER_CHECK',now(),'user_a');
  `);
  assertMigrationRejected(schema, /AquacultureObservation rows reference a cycle or cohort/i);
});

test("migration rejects a cross-division DailyReport -> Media join", () => {
  const schema = createSchema(`relationship_report_media_division_${process.pid}`);
  base(schema);
  twoDivisions(schema);
  sql(schema, `
    INSERT INTO "Media" ("id","filename","mimeType","size","storageKey","divisionId","uploadedById")
      VALUES ('media_b','b.jpg','image/jpeg',10,'key_b','div_b','user_a');
    INSERT INTO "DailyReport" ("id","divisionId","authorId","reportDate","notes")
      VALUES ('report_a','div_a','user_a',now(),'A');
    INSERT INTO "_DailyReportToMedia" ("A","B") VALUES ('report_a','media_b');
  `);
  assertMigrationRejected(schema, /DailyReport media joins cross organisations or divisions/i);
});

test("migration rejects a cross-division Transaction -> Media join", () => {
  const schema = createSchema(`relationship_transaction_media_division_${process.pid}`);
  base(schema);
  twoDivisions(schema);
  sql(schema, `
    INSERT INTO "FinancialAccount" ("id","name","kind") VALUES ('acct_a','Business','BUSINESS');
    INSERT INTO "Media" ("id","filename","mimeType","size","storageKey","divisionId","uploadedById")
      VALUES ('media_b','b.jpg','image/jpeg',10,'key_b','div_b','user_a');
    INSERT INTO "Transaction" ("id","accountId","divisionId","type","amount","occurredAt","description","recordedById")
      VALUES ('tx_a','acct_a','div_a','INCOME',100,now(),'Sale','user_a');
    INSERT INTO "_MediaToTransaction" ("A","B") VALUES ('media_b','tx_a');
  `);
  assertMigrationRejected(schema, /Transaction media joins cross organisations or divisions/i);
});
