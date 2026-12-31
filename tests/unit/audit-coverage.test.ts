import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const SERVICE_DIR = path.join(process.cwd(), "src/lib/services");
const DIRECT_PRISMA_WRITE = /await prisma\.\w+\.(?:create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/;
const TX_WRITE = /tx\.\w+\.(?:create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/;

// Helpers that write only inside a caller's audited transaction. Keep this
// list short and justified; anything else must own its audit event.
const CALLER_AUDITED = new Map([
  ["fulfilWithinTransaction", "called only from audited fulfilOrder and recordDelivery"],
  ["resolveBreed", "runs inside the audited animal create/update transaction"]
]);

// Every audit action the service layer is expected to emit. Adding a material
// mutation without an action here fails the test.
const EXPECTED_ACTIONS = [
  "animal.certificate.record",
  "animal.certificate.reject",
  "animal.certificate.verify",
  "animal.create",
  "animal.health.record",
  "animal.move",
  "animal.update",
  "animal_group.create",
  "aqua.cohort.create",
  "aqua.cycle.create",
  "aqua.feeding.record",
  "aqua.holdings.snapshot.create",
  "aqua.holdings.snapshot.verify",
  "aqua.incident.evidence.attach",
  "aqua.incident.open",
  "aqua.incident.update",
  "aqua.inspection.record",
  "aqua.mortality.record",
  "aqua.observation.record",
  "aqua.recount.record",
  "aqua.treatment.record",
  "aqua.unit.create",
  "asset.agreement.create",
  "asset.create",
  "asset.update",
  "asset.verify",
  "batch.complete",
  "batch.create",
  "breeding.create",
  "competency.assess",
  "competency.create",
  "customer.create",
  "daily_report.review",
  "daily_report.submit",
  "division.access.grant",
  "division.create",
  "finance.category.create",
  "finance.transaction.create",
  "finance.transaction.reverse",
  "facility.create",
  "facility.maintenance.decide",
  "facility.maintenance.record",
  "facility.update",
  "finance.transaction.review",
  "forecast.generate",
  "harvest.create",
  "harvest.dispute",
  "harvest.verify",
  "historical_import.approve",
  "historical_import.execute",
  "historical_import.preview",
  "ingredient.create",
  "ingredient.stock.record",
  "inventory.item.create",
  "inventory.movement.dispute",
  "inventory.movement.record",
  "inventory.movement.verify",
  "responsibility.assign",
  "shift.assign",
  "shift.cancel",
  "shift.create",
  "shift.publish",
  "shift.respond",
  "training.record",
  "litter.create",
  "location.create",
  "media.discard",
  "media.upload",
  "order.cancel",
  "order.create",
  "order.delivery.record",
  "order.fulfil",
  "order.payment.record",
  "procurement.engagement.create",
  "procurement.engagement.restore",
  "procurement.engagement.suspend",
  "procurement.order.abort",
  "procurement.order.approve",
  "procurement.order.create",
  "procurement.order.receive",
  "procurement.order.reject",
  "procurement.order.submit",
  "product.create",
  "recipe.create",
  "supplier.create",
  "task.complete",
  "task.create",
  "user.create",
  "ai_capture.run.request",
  "ai_capture.suggestion.accept",
  "ai_capture.suggestion.reject",
  "knowledge_capture.record"
].sort();

function serviceSources() {
  return readdirSync(SERVICE_DIR)
    .filter((file) => file.endsWith(".ts"))
    .map((file) => ({ file, source: readFileSync(path.join(SERVICE_DIR, file), "utf8") }));
}

function functionBlocks(source: string) {
  const blocks: { name: string; body: string }[] = [];
  const pattern = /(?:export )?async function (\w+)\(/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    const end = source.indexOf("\n}\n", match.index);
    if (end === -1) break;
    blocks.push({ name: match[1], body: source.slice(match.index, end + 3) });
    pattern.lastIndex = end;
  }
  return blocks;
}

test("no service writes through the global Prisma client", () => {
  for (const { file, source } of serviceSources()) {
    assert.doesNotMatch(
      source,
      DIRECT_PRISMA_WRITE,
      `${file} must write through a transaction client, not prisma directly`
    );
  }
});

test("every writing service function has a transaction-bound audit event", () => {
  for (const { file, source } of serviceSources()) {
    for (const block of functionBlocks(source)) {
      if (!TX_WRITE.test(block.body)) continue;
      if (CALLER_AUDITED.has(block.name)) continue;

      const hasWithAudit = block.body.includes("withAudit(");
      const hasInlineAudit =
        block.body.includes("recordAudit(") &&
        (block.body.includes("withSerializable(") || block.body.includes("$transaction("));
      assert.ok(
        hasWithAudit || hasInlineAudit,
        `${file}:${block.name} writes business data without an audit event in the same transaction`
      );
    }
  }
});

test("audit calls never run outside a transaction", () => {
  for (const { file, source } of serviceSources()) {
    for (const block of functionBlocks(source)) {
      if (!block.body.includes("recordAudit(")) continue;
      assert.ok(
        block.body.includes("withSerializable(") ||
          block.body.includes("$transaction(") ||
          block.body.includes("withAudit("),
        `${file}:${block.name} records an audit event outside a transaction`
      );
    }
  }
});

test("the audit action inventory matches the service layer", () => {
  const found = new Set<string>();
  for (const { source } of serviceSources()) {
    for (const match of source.matchAll(/action:\s*"([^"]+)"/g)) found.add(match[1]);
  }
  assert.deepEqual([...found].sort(), EXPECTED_ACTIONS);
});
