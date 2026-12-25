import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

export const PRODUCTION_NEON_HOST = "ep-sweet-cloud-amgue69a.c-5.us-east-1.aws.neon.tech";

export function shouldRunProductionMigrations(env = process.env) {
  return env.VERCEL_ENV === "production";
}

export function validateProductionMigrationUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length === 0) {
    throw new Error("MIGRATION_DATABASE_URL is required for production migrations.");
  }

  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("MIGRATION_DATABASE_URL must be a valid PostgreSQL connection URL.");
  }

  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error("MIGRATION_DATABASE_URL must use the PostgreSQL protocol.");
  }
  if (url.hostname !== PRODUCTION_NEON_HOST || url.hostname.includes("-pooler")) {
    throw new Error("Refusing migration: database host is not the approved direct production Neon endpoint.");
  }
  if (decodeURIComponent(url.username) !== "rhema_migrator") {
    throw new Error("Refusing migration: the connection must use the dedicated rhema_migrator role.");
  }
  if (url.pathname.replace(/^\/+/, "") !== "rhema_farm_os") {
    throw new Error("Refusing migration: database name is not rhema_farm_os.");
  }
  if (!url.password) {
    throw new Error("Refusing migration: migration credentials are missing.");
  }

  return url;
}

function runPrisma(args, databaseUrl) {
  const cliPath = resolve("node_modules/prisma/build/index.js");
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });

  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    return false;
  }
  return true;
}

export function main(env = process.env) {
  if (!shouldRunProductionMigrations(env)) {
    console.log("Production migrations skipped: this is not a Vercel production build.");
    return;
  }

  const migrationUrl = validateProductionMigrationUrl(env.MIGRATION_DATABASE_URL);
  console.log("Applying checked-in Prisma migrations to the approved production database.");

  if (!runPrisma(["migrate", "deploy"], migrationUrl.toString())) return;
  console.log("Verifying production migration status.");
  runPrisma(["migrate", "status"], migrationUrl.toString());
}

const invokedPath = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invokedPath === import.meta.url) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Production migration failed.");
    process.exitCode = 1;
  }
}
