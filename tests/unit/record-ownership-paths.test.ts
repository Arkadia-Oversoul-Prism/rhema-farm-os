import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * A record whose `divisionId` is nullable can be written with no owner. Such a
 * record is invisible to every division-scoped read and skipped by every
 * `if (record.divisionId) assertDivisionAccess(...)` guard, so every creation
 * site must resolve its division through `resolveRecordDivision`.
 *
 * The domain below is derived from the repository at test time, not restated:
 * the models come from `prisma/schema.prisma` and the call sites from
 * `src/lib/services`. A newly added nullable-division model, or a new creation
 * site for an existing one, fails here until it is routed through the resolver
 * or registered as structurally owned with a reason.
 */

const ROOT = join(import.meta.dirname, "..", "..");
const SERVICES = join(ROOT, "src", "lib", "services");
const SCHEMA = join(ROOT, "prisma", "schema.prisma");

/**
 * Creation sites whose owner is structurally guaranteed by a non-null parent
 * column or a required input field, so the resolver would only re-prove it.
 */
const STRUCTURALLY_OWNED: Record<string, string> = {
  "sales.ts::addPayment":
    "Order.divisionId is a required column; assertDivisionAccess runs on the order, and both the transaction and the stock movement copy order.divisionId.",
  "finance.ts::reverseTransaction":
    "Copies original.divisionId after assertRecordDivision authorises the original, so the reversal cannot be owned by a division the actor cannot reach.",
  "feed.ts::createBatch":
    "batchInput.divisionId is z.string().min(1) — required — and assertDivisionAccess ran on it.",
  "media.ts::createMedia":
    "Guards the ownerless case itself with a stricter rule than the shared resolver — no division requires org:manage — so routing it through resolveRecordDivision would widen access for an org-wide role that lacks that capability.",
  "workforce.ts::createCompetency":
    "Competency is an organisation-level definition: orgId is always set. A division-scoped definition requires MANAGE on that division and an organisation-wide one requires user:manage — stricter than the shared resolver's org-wide access — so routing it through resolveRecordDivision would widen access.",
  "workforce.ts::assignResponsibility":
    "OperationalResponsibility.orgId is a required column and owns the row; divisionId is null exactly when scope is ORGANISATION. Recording either scope requires user:manage, which is stricter than the shared resolver, so the resolver would widen an organisation-authority act.",
  "feed.ts::completeBatch":
    "batch.divisionId is a required column read from the production batch the actor was authorised against."
};

export function nullableDivisionModels(schema: string): string[] {
  const models: string[] = [];
  for (const block of schema.split(/\nmodel\s+/).slice(1)) {
    const name = block.slice(0, block.indexOf(" ")).trim();
    const body = block.slice(0, block.indexOf("\n}"));
    if (/^\s*divisionId\s+String\?/m.test(body)) models.push(name);
  }
  return models;
}

type Site = { file: string; fn: string; model: string; guarded: boolean };

function functionRanges(source: string): { name: string; start: number; end: number }[] {
  const starts = [...source.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g)];
  return starts.map((match, index) => ({
    name: match[1],
    start: match.index ?? 0,
    end: index + 1 < starts.length ? (starts[index + 1].index ?? source.length) : source.length
  }));
}

export function creationSites(file: string, source: string, models: string[]): Site[] {
  const ranges = functionRanges(source);
  const sites: Site[] = [];
  for (const model of models) {
    const lower = model[0].toLowerCase() + model.slice(1);
    for (const match of source.matchAll(new RegExp(`\\b${lower}\\.create\\(`, "g"))) {
      const at = match.index ?? 0;
      const range = ranges.find((candidate) => at >= candidate.start && at < candidate.end);
      sites.push({
        file,
        fn: range?.name ?? "<top-level>",
        model,
        guarded: (range ? source.slice(range.start, range.end) : source).includes("resolveRecordDivision")
      });
    }
  }
  return sites;
}

function scan(services: Record<string, string>, models: string[]): Site[] {
  return Object.entries(services).flatMap(([file, source]) => creationSites(file, source, models));
}

function loadServices(): Record<string, string> {
  const services: Record<string, string> = {};
  for (const file of readdirSync(SERVICES).filter((name) => name.endsWith(".ts"))) {
    services[file] = readFileSync(join(SERVICES, file), "utf8");
  }
  return services;
}

test("the schema really declares nullable-division models, so the scan has a domain", () => {
  const models = nullableDivisionModels(readFileSync(SCHEMA, "utf8"));
  assert.ok(models.length > 0, "no nullable divisionId model found — the derivation is broken");
  for (const expected of ["Asset", "Product", "Transaction", "StockMovement"]) {
    assert.ok(models.includes(expected), `${expected} should be a nullable-division model`);
  }
});

test("every creation site for a nullable-division model resolves its owner", () => {
  const models = nullableDivisionModels(readFileSync(SCHEMA, "utf8"));
  const sites = scan(loadServices(), models);
  assert.ok(sites.length > 0, "no creation site found — the scan is vacuous");

  const unguarded = sites
    .filter((site) => !site.guarded)
    .filter((site) => !STRUCTURALLY_OWNED[`${site.file}::${site.fn}`])
    .map((site) => `${site.file}::${site.fn} creates ${site.model} with no owner resolution`);

  assert.deepEqual(unguarded, [], `unguarded ownerless-record creation sites:\n${unguarded.join("\n")}`);
});

test("the structural-ownership allowlist names real sites, so it cannot rot into decoration", () => {
  const models = nullableDivisionModels(readFileSync(SCHEMA, "utf8"));
  const sites = new Set(scan(loadServices(), models).map((site) => `${site.file}::${site.fn}`));
  for (const key of Object.keys(STRUCTURALLY_OWNED)) {
    assert.ok(sites.has(key), `allowlist entry ${key} no longer names a creation site`);
  }
});

test("the detector reports an unguarded creation site, so it is not trivially true", () => {
  const models = ["Product"];
  const vulnerable = `
export async function createProduct(actor: Actor, input: unknown) {
  if (data.divisionId) await assertDivisionAccess(actor, data.divisionId, "WRITE");
  return withAudit((tx) => tx.product.create({ data: { divisionId: data.divisionId, name: data.name } }));
}
`;
  const sites = creationSites("planted.ts", vulnerable, models);
  assert.equal(sites.length, 1);
  assert.equal(sites[0].guarded, false, "the pre-repair shape must be reported as unguarded");

  const repaired = vulnerable.replace(
    'if (data.divisionId) await assertDivisionAccess(actor, data.divisionId, "WRITE");',
    'const divisionId = await resolveRecordDivision(actor, data.divisionId, "WRITE");'
  );
  assert.equal(creationSites("planted.ts", repaired, models)[0].guarded, true);
});

test("a creation site in a different function does not launder an unguarded one", () => {
  const source = `
export async function guarded(actor: Actor) {
  await resolveRecordDivision(actor, null, "WRITE");
}
export async function unguarded(actor: Actor, data: any) {
  return tx.asset.create({ data: { divisionId: data.divisionId } });
}
`;
  const sites = creationSites("planted.ts", source, ["Asset"]);
  assert.equal(sites.length, 1);
  assert.equal(sites[0].fn, "unguarded");
  assert.equal(sites[0].guarded, false);
});
