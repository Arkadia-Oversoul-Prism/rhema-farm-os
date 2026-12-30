/**
 * Guardrails for every code path in this repository that can write to a
 * database: migrations, `migrate reset`, seeds and the test harnesses.
 *
 * The execution platform injects a `DATABASE_URL` belonging to an unrelated
 * project into the environment. A `prisma migrate reset --force` or a seed run
 * that inherits that variable destroys a database this product does not own.
 * Refusal is the default; remote use requires naming the exact host.
 *
 * Deliberately plain ESM so the TypeScript suites, the `node --test` .mjs
 * suites and the tsx scripts all import one implementation.
 */

import { execFileSync } from "node:child_process";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Databases this product never owns, regardless of the host they resolve to. */
const FOREIGN_DATABASE_NAME_PATTERNS = [
  /personal_writer/i,
  /arkadia/i,
  /church[_-]?media[_-]?os/i,
];

export class UnsafeDatabaseError extends Error {
  constructor(message, target) {
    super(message);
    this.name = "UnsafeDatabaseError";
    this.target = target;
  }
}

function parseUrl(raw) {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new UnsafeDatabaseError("No database URL is set. Refusing to continue.");
  }

  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeDatabaseError("The database URL is not a valid connection string.");
  }

  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new UnsafeDatabaseError(`Unsupported database protocol "${url.protocol}".`);
  }

  const databaseName = decodeURIComponent(url.pathname).replace(/^\/+/, "").split("?")[0];
  if (!databaseName) {
    throw new UnsafeDatabaseError("The database URL does not name a database.");
  }

  return { host: url.hostname, databaseName };
}

/**
 * Inspects a database URL without connecting to it.
 *
 * `isLocal` reports loopback only. `explicitlyAllowed` reports that this exact
 * host was named in RHEMA_FARM_OS_ALLOWED_REMOTE_HOSTS, which is the only way a
 * non-loopback target is ever accepted.
 */
export function inspectDatabaseUrl(raw, env = process.env) {
  const { host, databaseName } = parseUrl(raw);
  const hostname = host.toLowerCase();

  const allowedHosts = (env.RHEMA_FARM_OS_ALLOWED_REMOTE_HOSTS ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  return {
    host,
    databaseName,
    isLocal: LOOPBACK_HOSTS.has(hostname),
    explicitlyAllowed: allowedHosts.includes(hostname),
  };
}

/**
 * Throws unless the URL names a database this product is permitted to write to.
 *
 * Every predicate is a refusal, so a URL that satisfies none of them throws
 * rather than falling through to a default.
 */
export function assertSafeDatabaseUrl(raw, env = process.env) {
  // The default is resolved from `env`, not from `process.env`: a caller that
  // supplies an environment is asking this function to judge *that* environment,
  // and a default parameter would silently read the ambient one instead.
  const target = inspectDatabaseUrl(raw === undefined ? env.DATABASE_URL : raw, env);

  const foreignName = FOREIGN_DATABASE_NAME_PATTERNS.find((pattern) =>
    pattern.test(target.databaseName),
  );
  if (foreignName) {
    throw new UnsafeDatabaseError(
      `Refusing database "${target.databaseName}": it is a known foreign database, not a Rhema Farm OS database.`,
      target,
    );
  }

  if (typeof env.ARKADIA_DATABASE_URL === "string" && raw === env.ARKADIA_DATABASE_URL) {
    throw new UnsafeDatabaseError("Refusing the Arkadia DATABASE_URL.", target);
  }

  if (!target.isLocal && !target.explicitlyAllowed) {
    throw new UnsafeDatabaseError(
      `Refusing non-loopback database host "${target.host}". ` +
        `Local databases are the default; to target a remote host deliberately, ` +
        `name it in RHEMA_FARM_OS_ALLOWED_REMOTE_HOSTS.`,
      target,
    );
  }

  return target;
}

/**
 * The single permitted way to run `prisma migrate reset --force`.
 *
 * Callers pass the URL they intend to reset; it is validated here and then
 * exported explicitly, rather than letting the child inherit an ambient
 * DATABASE_URL that no one chose.
 */
export function resetTestDatabase(rawUrl, { cwd = process.cwd(), execFileSync: run = execFileSync } = {}) {
  const target = assertSafeDatabaseUrl(rawUrl);

  run("npx", ["prisma", "migrate", "reset", "--force", "--skip-generate", "--skip-seed"], {
    cwd,
    env: { ...process.env, DATABASE_URL: rawUrl },
    stdio: "pipe",
  });

  return target;
}
