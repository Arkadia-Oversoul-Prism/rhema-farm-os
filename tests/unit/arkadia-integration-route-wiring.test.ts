import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Source-level guards for the parts that need a Next.js runtime to import.
 * They are tests of *wiring*: an adapter that exists but is not called by any
 * route is not an integration, and an adapter that grows a write path stops being
 * the read-only surface this stage must prove.
 */

const root = process.cwd();
const read = (relative: string) => readFileSync(path.join(root, relative), "utf8");

describe("routes are wired to the handler and the real dependencies", () => {
  test("the discovery route calls the handler with production dependencies", () => {
    const source = read("src/app/api/integration/arkadia/discovery/route.ts");
    assert.match(source, /from "@\/lib\/integration\/arkadia\/handler"/);
    assert.match(source, /handleDiscovery\(request, integrationDependencies\(\)\)/);
    assert.match(source, /from "@\/lib\/integration\/arkadia\/dependencies"/);
  });

  test("the health route reports configuration without the database", () => {
    const source = read("src/app/api/integration/arkadia/health/route.ts");
    assert.match(source, /handleHealth\(\{ baseUrl: arkadiaPlatformBaseUrl\(\) \}\)/);
    assert.doesNotMatch(source, /prisma/);
  });

  test("neither route exports a write verb", () => {
    for (const file of [
      "src/app/api/integration/arkadia/discovery/route.ts",
      "src/app/api/integration/arkadia/health/route.ts"
    ]) {
      const source = read(file);
      for (const verb of ["POST", "PUT", "PATCH", "DELETE"]) {
        assert.doesNotMatch(source, new RegExp(`export async function ${verb}\\b`), `${file} must not export ${verb}`);
      }
      assert.match(source, /export async function GET\b/, `${file} must export GET`);
    }
  });

  test("the dependency module reads the platform origin from configuration, not a literal", () => {
    const source = read("src/lib/integration/arkadia/dependencies.ts");
    assert.match(source, /process\.env\.ARKADIA_PLATFORM_BASE_URL/);
    assert.match(source, /prismaFarmReadPort/);
    assert.doesNotMatch(source, /https?:\/\//, "no platform origin may be hard-coded");
  });

  test("the documented environment variable is in .env.example", () => {
    assert.match(read(".env.example"), /^ARKADIA_PLATFORM_BASE_URL=""/m);
  });
});

describe("the read path cannot write", () => {
  test("the repository issues only read operations", () => {
    const source = read("src/lib/integration/arkadia/repository.ts");
    const writes = source.match(/prisma\.[a-zA-Z]+\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/g);
    assert.equal(writes, null, `repository must not write: ${writes?.join(", ")}`);
    assert.ok((source.match(/prisma\.[a-zA-Z]+\.find(Many|First|Unique)/g) ?? []).length >= 8);
  });

  test("the port declares no mutating method", () => {
    const source = read("src/lib/integration/arkadia/port.ts");
    const mutators = source.match(/\b(create|update|upsert|delete|write|save|revoke|promote)\w*\(/gi) ?? [];
    assert.deepEqual(mutators, [], `port must not declare mutators: ${mutators.join(", ")}`);
  });

  test("the discovery orchestration performs no writes and forwards no platform token", () => {
    const source = read("src/lib/integration/arkadia/discovery.ts");
    assert.doesNotMatch(source, /\.(create|update|upsert|delete)\b\s*\(/);
    // The token is passed to the client only; it is never placed on a result object.
    assert.doesNotMatch(source, /token:\s*token/);
    assert.doesNotMatch(source, /authorization/i);
  });
});
