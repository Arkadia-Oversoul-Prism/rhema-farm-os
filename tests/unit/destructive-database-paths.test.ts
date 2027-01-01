import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

/**
 * A database write must be reachable only through the shared guard.
 *
 * This scans the repository rather than naming a list of files, so a new
 * suite that copies a `migrate reset` cannot enter the tree unguarded. The
 * domain is derived at test time for exactly that reason.
 */

const GUARD = "src/lib/db/safety.mjs";

/** Operations that write to, or destroy, a database. */
const WRITE_OPERATIONS = [
  { label: "prisma migrate reset", pattern: /"migrate"\s*,\s*"reset"/ },
  { label: "prisma migrate deploy", pattern: /"migrate"\s*,\s*"deploy"/ },
  { label: "prisma migrate dev", pattern: /"migrate"\s*,\s*"dev"/ },
  { label: "drop database", pattern: /\bDROP\s+DATABASE\b/i },
];

/**
 * Files that carry their own purpose-built validation instead of the shared
 * guard. Each is asserted below to still contain its own refusal, so this
 * exemption cannot silently become an unguarded hole.
 */
const SELF_GUARDED = {
  "scripts/production-migrations.mjs": [/MIGRATION_DATABASE_URL/, /Refusing migration/, /VERCEL_ENV/],
};

/**
 * Files that describe the operations without performing them: this scanner
 * defines the patterns, and the guard's unit test quotes the reset argv in its
 * assertions. Both are asserted to stay in this list by name.
 */
const DESCRIBES_WITHOUT_PERFORMING = [
  "tests/unit/database-safety.test.ts",
  "tests/unit/destructive-database-paths.test.ts",
];

const SCAN_ROOTS = ["tests", "scripts", "prisma"];
const SOURCE_FILE = /\.(ts|mts|mjs|js|cjs)$/;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (SOURCE_FILE.test(entry.name)) out.push(relative(process.cwd(), full).split(sep).join("/"));
  }
  return out;
}

/** Source with comments removed, so prose about a reset is not a call site. */
function code(file: string): string {
  return readFileSync(join(process.cwd(), file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function scannedFiles(): string[] {
  return SCAN_ROOTS.flatMap((root) => walk(join(process.cwd(), root))).filter((file) => {
    try {
      return statSync(join(process.cwd(), file)).isFile();
    } catch {
      return false;
    }
  });
}

function writes(file: string): string[] {
  const source = code(file);
  return WRITE_OPERATIONS.filter(({ pattern }) => pattern.test(source)).map(({ label }) => label);
}

function importsGuard(file: string): boolean {
  return /from\s+["'][^"']*safety\.mjs["']/.test(code(file));
}

test("every database-writing file in the repository is routed through the shared guard", () => {
  const offenders = scannedFiles()
    .filter((file) => writes(file).length > 0)
    .filter((file) => !(file in SELF_GUARDED))
    .filter((file) => !DESCRIBES_WITHOUT_PERFORMING.includes(file))
    .filter((file) => !importsGuard(file))
    .map((file) => `${file} (${writes(file).join(", ")})`);

  assert.deepEqual(offenders, [], `unguarded database writes found: ${offenders.join("; ")}`);
});

test("no caller builds the destructive reset argv itself; it belongs to the guard", () => {
  const holders = scannedFiles()
    .filter((file) => /"migrate"\s*,\s*"reset"/.test(code(file)))
    .filter((file) => !DESCRIBES_WITHOUT_PERFORMING.includes(file))
    .sort();

  assert.deepEqual(holders, [], "the reset argv must live in exactly one place");
  assert.match(code(GUARD), /"migrate"\s*,\s*"reset"/);
});

/**
 * The named users below are the write paths the guard was introduced for. The
 * assertion requires them, and does not forbid further callers: adopting the
 * guard is the behaviour this test wants, so an exact enumeration would redden
 * on the very change it is asking for. A dropped import still fails here.
 */
const REQUIRED_GUARD_USERS = [
  "prisma/seed.ts",
  "tests/atomicity/arkadia-integration-readers.test.ts",
  "tests/atomicity/audit.test.ts",
  "tests/atomicity/facilities.test.ts",
  "tests/atomicity/historical-import.test.ts",
  "tests/backup/backup.test.mjs",
  "tests/e2e/harness.mjs",
  "tests/unit/database-safety.test.ts",
];

test("the guard is actually used by the write paths that exist", () => {
  const users = scannedFiles()
    .filter((file) => importsGuard(file) && file !== GUARD)
    .sort();

  for (const file of REQUIRED_GUARD_USERS) {
    assert.ok(users.includes(file), `${file} must route its database writes through ${GUARD}`);
  }
});

test("a self-guarded exemption still carries its own refusal", () => {
  for (const [file, expectations] of Object.entries(SELF_GUARDED)) {
    const source = code(file);
    for (const pattern of expectations) {
      assert.match(source, pattern, `${file} must keep its own guard (${pattern})`);
    }
  }
});

test("the describe-only list is exactly the files that justify it", () => {
  const declared = [...DESCRIBES_WITHOUT_PERFORMING].sort();
  const observed = declared.filter((file) => writes(file).length > 0);

  assert.deepEqual(
    observed,
    declared,
    "every described entry must still describe a write it does not perform",
  );
});
