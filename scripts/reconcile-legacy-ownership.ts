import { Prisma, PrismaClient } from "@prisma/client";
import { readFileSync } from "node:fs";
import { assertSafeDatabaseTarget } from "./database-target";

const MAPPING_TABLE = "_LegacyOrgMapping";
const MAPPING_COLUMNS = [
  { name: "tableName", dataType: "text", nullable: false },
  { name: "recordId", dataType: "text", nullable: false },
  { name: "orgId", dataType: "text", nullable: false }
] as const;

const MAPPING_TABLES = [
  "Supplier",
  "Ingredient",
  "Recipe",
  "Customer",
  "AuditEvent",
  "Media",
  "Asset",
  "FinishedGood",
  "Product",
  "StockMovement",
  "Transaction"
] as const;

type MappingTable = (typeof MAPPING_TABLES)[number];

type Mapping = {
  table: MappingTable;
  id: string;
  orgId: string;
};

type Args = {
  file?: string;
  apply: boolean;
  cleanup: boolean;
};

type PreflightRow = {
  tableName: string;
  recordId: string;
  orgs: string[];
  reason: string;
};

class DryRunRollback extends Error {
  constructor(public readonly report: unknown) {
    super("dry run");
  }
}

function parseArgs(argv: string[]): Args {
  const args: Args = { apply: false, cleanup: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--apply") args.apply = true;
    else if (arg === "--cleanup") args.cleanup = true;
    else if (arg === "--file") {
      args.file = argv[index + 1];
      index += 1;
    } else if (arg.startsWith("--file=")) {
      args.file = arg.slice("--file=".length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return args;
}

function loadMappings(file: string): Mapping[] {
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { mappings?: unknown };
  if (!Array.isArray(parsed.mappings)) throw new Error('Mapping file must contain a "mappings" array.');
  const seen = new Set<string>();
  return parsed.mappings.map((entry, index) => {
    if (!entry || typeof entry !== "object") throw new Error(`Mapping ${index + 1} is not an object.`);
    const row = entry as Record<string, unknown>;
    if (typeof row.table !== "string" || !MAPPING_TABLES.includes(row.table as MappingTable)) {
      throw new Error(`Mapping ${index + 1} has an unsupported table.`);
    }
    if (typeof row.id !== "string" || row.id.trim().length === 0) {
      throw new Error(`Mapping ${index + 1} has an empty record id.`);
    }
    if (typeof row.orgId !== "string" || row.orgId.trim().length === 0) {
      throw new Error(`Mapping ${index + 1} has an empty organisation id.`);
    }
    const key = `${row.table}:${row.id}`;
    if (seen.has(key)) throw new Error(`Duplicate mapping for ${key}.`);
    seen.add(key);
    return { table: row.table as MappingTable, id: row.id, orgId: row.orgId };
  });
}

function arrayExpr(expressions: string[]): string {
  return `ARRAY(SELECT DISTINCT x FROM unnest(ARRAY[${expressions.join(", ")}]::text[]) AS x WHERE x IS NOT NULL)`;
}

async function hasColumn(tx: Prisma.TransactionClient, table: string, column: string): Promise<boolean> {
  const rows = await tx.$queryRawUnsafe<Array<{ present: number }>>(
    `SELECT 1 AS present FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2
      LIMIT 1`,
    table,
    column
  );
  return rows.length > 0;
}

async function recordExists(tx: Prisma.TransactionClient, table: MappingTable, id: string): Promise<boolean> {
  const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT "id" FROM "${table}" WHERE "id" = $1 LIMIT 1`,
    id
  );
  return rows.length > 0;
}

async function existingOrg(tx: Prisma.TransactionClient, table: MappingTable, id: string): Promise<string | null | undefined> {
  if (!(await hasColumn(tx, table, "orgId"))) return undefined;
  const rows = await tx.$queryRawUnsafe<Array<{ orgId: string | null }>>(
    `SELECT "orgId" FROM "${table}" WHERE "id" = $1 LIMIT 1`,
    id
  );
  return rows[0]?.orgId;
}

async function mappingTableExists(tx: Prisma.TransactionClient): Promise<boolean> {
  const rows = await tx.$queryRawUnsafe<Array<{ name: string | null }>>(
    `SELECT to_regclass('"_LegacyOrgMapping"')::text AS "name"`
  );
  return Boolean(rows[0]?.name);
}

async function validateMappingTable(tx: Prisma.TransactionClient): Promise<void> {
  const columns = await tx.$queryRawUnsafe<Array<{ name: string; dataType: string; nullable: string }>>(
    `SELECT column_name AS "name", data_type AS "dataType", is_nullable AS "nullable"
       FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = '${MAPPING_TABLE}'
      ORDER BY ordinal_position`
  );
  const expected = MAPPING_COLUMNS.map((column) => `${column.name}:${column.dataType}:${column.nullable ? "YES" : "NO"}`);
  const actual = columns.map((column) => `${column.name}:${column.dataType}:${column.nullable}`);
  if (actual.length !== expected.length || actual.some((column, index) => column !== expected[index])) {
    throw new Error(
      `"${MAPPING_TABLE}" does not have the expected structure (tableName/recordId/orgId TEXT NOT NULL); refusing to continue.`
    );
  }

  const primaryKey = await tx.$queryRawUnsafe<Array<{ name: string }>>(
    `SELECT kcu.column_name AS "name"
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON kcu.constraint_name = tc.constraint_name
        AND kcu.constraint_schema = tc.constraint_schema
      WHERE tc.table_schema = current_schema()
        AND tc.table_name = '${MAPPING_TABLE}'
        AND tc.constraint_type = 'PRIMARY KEY'
      ORDER BY kcu.ordinal_position`
  );
  if (primaryKey.map((row) => row.name).join(",") !== "tableName,recordId") {
    throw new Error(`"${MAPPING_TABLE}" must have a primary key on (tableName, recordId); refusing to continue.`);
  }

  const unknownTables = await tx.$queryRawUnsafe<Array<{ tableName: string }>>(
    `SELECT DISTINCT "tableName" FROM "${MAPPING_TABLE}" ORDER BY "tableName"`
  );
  for (const row of unknownTables) {
    if (!MAPPING_TABLES.includes(row.tableName as MappingTable)) {
      throw new Error(`"${MAPPING_TABLE}" contains an unsupported table name: ${row.tableName}.`);
    }
  }
}

async function ensureMappingTable(tx: Prisma.TransactionClient): Promise<void> {
  if (!(await mappingTableExists(tx))) {
    await tx.$executeRawUnsafe(
      `CREATE TABLE "${MAPPING_TABLE}" (
         "tableName" TEXT NOT NULL,
         "recordId" TEXT NOT NULL,
         "orgId" TEXT NOT NULL,
         PRIMARY KEY ("tableName", "recordId")
       )`
    );
  }
  await validateMappingTable(tx);
}

async function mappingTableReport(tx: Prisma.TransactionClient) {
  const rows = await tx.$queryRawUnsafe<Array<{ tableName: string; count: number }>>(
    `SELECT "tableName", count(*)::int AS "count" FROM "${MAPPING_TABLE}" GROUP BY "tableName" ORDER BY "tableName"`
  );
  return {
    total: rows.reduce((sum, row) => sum + Number(row.count), 0),
    tables: Object.fromEntries(rows.map((row) => [row.tableName, Number(row.count)]))
  };
}

async function cleanupMappingTable(tx: Prisma.TransactionClient) {
  if (!(await mappingTableExists(tx))) {
    return { status: "absent", table: MAPPING_TABLE, total: 0, tables: {} };
  }
  await validateMappingTable(tx);
  return { status: "cleaned", table: MAPPING_TABLE, ...(await mappingTableReport(tx)) };
}

async function preflight(tx: Prisma.TransactionClient): Promise<PreflightRow[]> {
  const single = `(SELECT "id" FROM single_org)`;
  const orgExpr = async (alias: string, table: string) =>
    (await hasColumn(tx, table, "orgId")) ? `${alias}."orgId"` : "NULL::text";

  const supplierOrg = await orgExpr("s", "Supplier");
  const ingredientOrg = await orgExpr("i", "Ingredient");
  const recipeOrg = await orgExpr("r", "Recipe");
  const customerOrg = await orgExpr("c", "Customer");
  const assetOrg = await orgExpr("a", "Asset");
  const productOrg = await orgExpr("p", "Product");
  const finishedOrg = await orgExpr("fg", "FinishedGood");
  const movementOrg = await orgExpr("sm", "StockMovement");
  const transactionOrg = await orgExpr("t", "Transaction");

  const candidates = [
    `SELECT 'Supplier' AS "tableName", s."id" AS "recordId",
      ${arrayExpr([`ms."orgId"`, supplierOrg, single])} AS "orgs"
      FROM "Supplier" s
      LEFT JOIN "_LegacyOrgMapping" ms ON ms."tableName" = 'Supplier' AND ms."recordId" = s."id"`,
    `SELECT 'Ingredient', i."id",
      ${arrayExpr([`mi."orgId"`, ingredientOrg, `ms."orgId"`, supplierOrg, single])}
      FROM "Ingredient" i
      LEFT JOIN "_LegacyOrgMapping" mi ON mi."tableName" = 'Ingredient' AND mi."recordId" = i."id"
      LEFT JOIN "Supplier" s ON s."id" = i."supplierId"
      LEFT JOIN "_LegacyOrgMapping" ms ON ms."tableName" = 'Supplier' AND ms."recordId" = s."id"`,
    `SELECT 'Recipe', r."id",
      ${arrayExpr([`mr."orgId"`, recipeOrg, `u."orgId"`, single])}
      FROM "Recipe" r
      LEFT JOIN "_LegacyOrgMapping" mr ON mr."tableName" = 'Recipe' AND mr."recordId" = r."id"
      LEFT JOIN "User" u ON u."id" = r."createdById"`,
    `SELECT 'Customer', c."id",
      ${arrayExpr([`mc."orgId"`, customerOrg, `u."orgId"`, single])}
      FROM "Customer" c
      LEFT JOIN "_LegacyOrgMapping" mc ON mc."tableName" = 'Customer' AND mc."recordId" = c."id"
      LEFT JOIN "User" u ON u."id" = c."createdById"`,
    `SELECT 'Asset', a."id",
      ${arrayExpr([`ma."orgId"`, assetOrg, `d."orgId"`, `u."orgId"`, `ld."orgId"`, single])}
      FROM "Asset" a
      LEFT JOIN "_LegacyOrgMapping" ma ON ma."tableName" = 'Asset' AND ma."recordId" = a."id"
      LEFT JOIN "Division" d ON d."id" = a."divisionId"
      LEFT JOIN "Location" l ON l."id" = a."locationId"
      LEFT JOIN "Division" ld ON ld."id" = l."divisionId"
      LEFT JOIN "User" u ON u."id" = a."createdById"`,
    `SELECT 'Product', p."id",
      ${arrayExpr([`mp."orgId"`, productOrg, `d."orgId"`, finishedOrg, `fgd."orgId"`, `od."orgId"`, single])}
      FROM "Product" p
      LEFT JOIN "_LegacyOrgMapping" mp ON mp."tableName" = 'Product' AND mp."recordId" = p."id"
      LEFT JOIN "Division" d ON d."id" = p."divisionId"
      LEFT JOIN "FinishedGood" fg ON fg."productId" = p."id"
      LEFT JOIN "Division" fgd ON fgd."id" = fg."divisionId"
      LEFT JOIN "OrderItem" oi ON oi."productId" = p."id"
      LEFT JOIN "Order" o ON o."id" = oi."orderId"
      LEFT JOIN "Division" od ON od."id" = o."divisionId"`,
    `SELECT 'FinishedGood', fg."id",
      ${arrayExpr([`mf."orgId"`, finishedOrg, `d."orgId"`, productOrg, `pd."orgId"`, `sd."orgId"`, single])}
      FROM "FinishedGood" fg
      LEFT JOIN "_LegacyOrgMapping" mf ON mf."tableName" = 'FinishedGood' AND mf."recordId" = fg."id"
      LEFT JOIN "Division" d ON d."id" = fg."divisionId"
      LEFT JOIN "Product" p ON p."id" = fg."productId"
      LEFT JOIN "Division" pd ON pd."id" = p."divisionId"
      LEFT JOIN "StockMovement" sm ON sm."finishedGoodId" = fg."id"
      LEFT JOIN "Division" sd ON sd."id" = sm."divisionId"`,
    `SELECT 'StockMovement', sm."id",
      ${arrayExpr([`mm."orgId"`, movementOrg, `d."orgId"`, ingredientOrg, `ms."orgId"`, finishedOrg, `fd."orgId"`, `u."orgId"`, single])}
      FROM "StockMovement" sm
      LEFT JOIN "_LegacyOrgMapping" mm ON mm."tableName" = 'StockMovement' AND mm."recordId" = sm."id"
      LEFT JOIN "Division" d ON d."id" = sm."divisionId"
      LEFT JOIN "Ingredient" i ON i."id" = sm."ingredientId"
      LEFT JOIN "Supplier" s ON s."id" = i."supplierId"
      LEFT JOIN "_LegacyOrgMapping" ms ON ms."tableName" = 'Supplier' AND ms."recordId" = s."id"
      LEFT JOIN "FinishedGood" fg ON fg."id" = sm."finishedGoodId"
      LEFT JOIN "Division" fd ON fd."id" = fg."divisionId"
      LEFT JOIN "User" u ON u."id" = sm."recordedById"`,
    `SELECT 'Transaction', t."id",
      ${arrayExpr([`mt."orgId"`, transactionOrg, `d."orgId"`, `u."orgId"`, `od."orgId"`, customerOrg, `cu."orgId"`, `mc."orgId"`, supplierOrg, `ms."orgId"`, single])}
      FROM "Transaction" t
      LEFT JOIN "_LegacyOrgMapping" mt ON mt."tableName" = 'Transaction' AND mt."recordId" = t."id"
      LEFT JOIN "Division" d ON d."id" = t."divisionId"
      LEFT JOIN "User" u ON u."id" = t."recordedById"
      LEFT JOIN "Order" o ON o."id" = t."orderId"
      LEFT JOIN "Division" od ON od."id" = o."divisionId"
      LEFT JOIN "Customer" c ON c."id" = t."customerId"
      LEFT JOIN "User" cu ON cu."id" = c."createdById"
      LEFT JOIN "_LegacyOrgMapping" mc ON mc."tableName" = 'Customer' AND mc."recordId" = c."id"
      LEFT JOIN "Supplier" s ON s."id" = t."supplierId"
      LEFT JOIN "_LegacyOrgMapping" ms ON ms."tableName" = 'Supplier' AND ms."recordId" = s."id"`
  ].join("\nUNION ALL\n");

  const rows = await tx.$queryRawUnsafe<Array<{ tableName: string; recordId: string; orgs: string[] }>>(
    `WITH single_org AS (
       SELECT CASE WHEN count(*) = 1 THEN min("id") ELSE NULL END AS "id" FROM "Organisation"
     ),
     candidates AS (${candidates})
     SELECT "tableName", "recordId", "orgs" FROM candidates
      WHERE cardinality("orgs") = 0 OR cardinality("orgs") > 1
      ORDER BY "tableName", "recordId"`
  );

  return rows.map((row) => ({
    tableName: row.tableName,
    recordId: row.recordId,
    orgs: row.orgs,
    reason: row.orgs.length === 0 ? "unresolved ownership" : "conflicting ownership"
  }));
}

async function relationConflicts(tx: Prisma.TransactionClient): Promise<PreflightRow[]> {
  const single = `(SELECT "id" FROM single_org)`;
  const orgExpr = async (alias: string, table: string) =>
    (await hasColumn(tx, table, "orgId")) ? `${alias}."orgId"` : "NULL::text";

  const customerOrg = await orgExpr("c", "Customer");
  const recipeOrg = await orgExpr("r", "Recipe");
  const productOrg = await orgExpr("p", "Product");
  const ingredientOrg = await orgExpr("i", "Ingredient");

  const rows = await tx.$queryRawUnsafe<Array<{ tableName: string; recordId: string; reason: string }>>(
    `WITH single_org AS (
       SELECT CASE WHEN count(*) = 1 THEN min("id") ELSE NULL END AS "id" FROM "Organisation"
     )
     SELECT 'Order' AS "tableName", o."id" AS "recordId", 'division/customer organisation' AS "reason"
       FROM "Order" o
       JOIN "Division" d ON d."id" = o."divisionId"
       JOIN "Customer" c ON c."id" = o."customerId"
       LEFT JOIN "User" cu ON cu."id" = c."createdById"
       LEFT JOIN "_LegacyOrgMapping" mc ON mc."tableName" = 'Customer' AND mc."recordId" = c."id"
      WHERE COALESCE(${customerOrg}, cu."orgId", mc."orgId", ${single}) IS NOT NULL
        AND d."orgId" <> COALESCE(${customerOrg}, cu."orgId", mc."orgId", ${single})
     UNION ALL
     SELECT 'ProductionBatch', pb."id", 'division/recipe/responsible user/ingredient organisation'
       FROM "ProductionBatch" pb
       JOIN "Division" d ON d."id" = pb."divisionId"
       LEFT JOIN "Recipe" r ON r."id" = pb."recipeId"
       LEFT JOIN "User" u ON u."id" = pb."responsibleUserId"
       LEFT JOIN "BatchIngredient" bi ON bi."batchId" = pb."id"
       LEFT JOIN "Ingredient" i ON i."id" = bi."ingredientId"
       LEFT JOIN "_LegacyOrgMapping" mr ON mr."tableName" = 'Recipe' AND mr."recordId" = r."id"
       LEFT JOIN "_LegacyOrgMapping" mi ON mi."tableName" = 'Ingredient' AND mi."recordId" = i."id"
      WHERE (COALESCE(${recipeOrg}, mr."orgId", ${single}) IS NOT NULL AND d."orgId" <> COALESCE(${recipeOrg}, mr."orgId", ${single}))
         OR (u."orgId" IS NOT NULL AND d."orgId" <> u."orgId")
         OR (COALESCE(${ingredientOrg}, mi."orgId", ${single}) IS NOT NULL AND d."orgId" <> COALESCE(${ingredientOrg}, mi."orgId", ${single}))
     UNION ALL
     SELECT 'OrderItem', oi."id", 'order/product/animal/cohort organisation'
       FROM "OrderItem" oi
       JOIN "Order" o ON o."id" = oi."orderId"
       JOIN "Division" d ON d."id" = o."divisionId"
       LEFT JOIN "Product" p ON p."id" = oi."productId"
       LEFT JOIN "Animal" a ON a."id" = oi."animalId"
       LEFT JOIN "Division" ad ON ad."id" = a."divisionId"
       LEFT JOIN "FishCohort" fc ON fc."id" = oi."cohortId"
       LEFT JOIN "AquacultureCycle" ac ON ac."id" = fc."cycleId"
       LEFT JOIN "AquacultureUnit" au ON au."id" = ac."unitId"
       LEFT JOIN "Division" aud ON aud."id" = au."divisionId"
      WHERE (${productOrg} IS NOT NULL AND d."orgId" <> ${productOrg})
         OR (ad."orgId" IS NOT NULL AND d."orgId" <> ad."orgId")
         OR (aud."orgId" IS NOT NULL AND d."orgId" <> aud."orgId")
     UNION ALL
     SELECT 'DailyReport', dr."id", 'division/author/location organisation'
       FROM "DailyReport" dr
       JOIN "Division" d ON d."id" = dr."divisionId"
       JOIN "User" u ON u."id" = dr."authorId"
       LEFT JOIN "Location" l ON l."id" = dr."locationId"
       LEFT JOIN "Division" ld ON ld."id" = l."divisionId"
      WHERE d."orgId" <> u."orgId" OR (ld."orgId" IS NOT NULL AND d."orgId" <> ld."orgId")
     UNION ALL
     SELECT 'Animal', a."id", 'division/location organisation'
       FROM "Animal" a
       JOIN "Division" d ON d."id" = a."divisionId"
       JOIN "Location" l ON l."id" = a."locationId"
       JOIN "Division" ld ON ld."id" = l."divisionId"
      WHERE d."orgId" <> ld."orgId"
     UNION ALL
     SELECT 'Payment', p."id", 'order/recorder organisation'
       FROM "Payment" p
       JOIN "Order" o ON o."id" = p."orderId"
       JOIN "Division" d ON d."id" = o."divisionId"
       JOIN "User" u ON u."id" = p."recordedById"
      WHERE d."orgId" <> u."orgId"
     UNION ALL
     SELECT 'Delivery', p."id", 'order/recorder organisation'
       FROM "Delivery" p
       JOIN "Order" o ON o."id" = p."orderId"
       JOIN "Division" d ON d."id" = o."divisionId"
       JOIN "User" u ON u."id" = p."recordedById"
      WHERE d."orgId" <> u."orgId"
     ORDER BY "tableName", "recordId"`
  );

  return rows.map((row) => ({ ...row, orgs: [] }));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.file && args.cleanup) throw new Error("Use --file or --cleanup, not both.");
  if (!args.file && !args.cleanup) throw new Error("Provide --file <mapping.json> or --cleanup.");
  const databaseUrl = process.env.DATABASE_URL;
  assertSafeDatabaseTarget(databaseUrl, { operation: "legacy ownership reconciliation" });
  const mappings = args.file ? loadMappings(args.file) : [];
  const prisma = new PrismaClient();
  const schema = new URL(databaseUrl as string).searchParams.get("schema");

  try {
    const report = await prisma.$transaction(
      async (tx) => {
        if (schema) {
          if (!/^[A-Za-z0-9_]+$/.test(schema)) throw new Error("DATABASE_URL schema must be a simple identifier.");
          await tx.$executeRawUnsafe(`SET LOCAL search_path TO "${schema}"`);
        }
        if (args.cleanup) {
          const cleanup = await cleanupMappingTable(tx);
          if (!args.apply && cleanup.status !== "absent") {
            throw new DryRunRollback({ ...cleanup, status: "would-clean", apply: false });
          }
          if (!args.apply) return { ...cleanup, apply: false };
          if (cleanup.status === "absent") return { ...cleanup, apply: true };
          await tx.$executeRawUnsafe(`DROP TABLE "${MAPPING_TABLE}"`);
          return { ...cleanup, apply: true };
        }

        await ensureMappingTable(tx);

        const orgRows = await tx.$queryRawUnsafe<Array<{ id: string }>>(`SELECT "id" FROM "Organisation"`);
        const orgs = new Set(orgRows.map((row) => row.id));
        const existingRows = await tx.$queryRawUnsafe<Array<{ tableName: string; recordId: string; orgId: string }>>(
          `SELECT "tableName", "recordId", "orgId" FROM "_LegacyOrgMapping"`
        );
        const existing = new Map(existingRows.map((row) => [`${row.tableName}:${row.recordId}`, row.orgId]));

        for (const mapping of mappings) {
          if (!orgs.has(mapping.orgId)) throw new Error(`Organisation "${mapping.orgId}" does not exist.`);
          if (!(await recordExists(tx, mapping.table, mapping.id))) {
            throw new Error(`${mapping.table} record "${mapping.id}" does not exist.`);
          }
          const prior = existing.get(`${mapping.table}:${mapping.id}`);
          if (prior && prior !== mapping.orgId) {
            throw new Error(`Conflicting mapping for ${mapping.table}:${mapping.id}: ${prior} vs ${mapping.orgId}.`);
          }
          const current = await existingOrg(tx, mapping.table, mapping.id);
          if (current !== undefined && current !== null && current !== mapping.orgId) {
            throw new Error(`${mapping.table}:${mapping.id} already belongs to ${current}; mapping to ${mapping.orgId} conflicts.`);
          }
          await tx.$executeRawUnsafe(
            `INSERT INTO "_LegacyOrgMapping" ("tableName", "recordId", "orgId")
             VALUES ($1, $2, $3)
             ON CONFLICT ("tableName", "recordId") DO NOTHING`,
            mapping.table,
            mapping.id,
            mapping.orgId
          );
        }

        const [unresolved, conflicts] = await Promise.all([preflight(tx), relationConflicts(tx)]);
        const report = {
          status: unresolved.length || conflicts.length ? "blocked" : "ok",
          dryRun: !args.apply,
          mappings: mappings.length,
          unresolved,
          conflicts
        };

        if (unresolved.length || conflicts.length) {
          throw new Error(JSON.stringify(report));
        }
        if (!args.apply) throw new DryRunRollback(report);
        return report;
      },
      { timeout: 60000, maxWait: 10000 }
    );
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    if (error instanceof DryRunRollback) {
      console.log(JSON.stringify(error.report, null, 2));
      return;
    }
    if (error instanceof Error) {
      try {
        const parsed = JSON.parse(error.message);
        console.log(JSON.stringify(parsed, null, 2));
      } catch {
        console.error(error.message);
      }
      process.exitCode = 1;
      return;
    }
    throw error;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
