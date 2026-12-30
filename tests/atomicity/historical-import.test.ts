import { after, before, test } from "node:test";
import { Prisma } from "@prisma/client";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { prisma } from "../../src/lib/db";
import * as historical from "../../src/lib/services/historical-import";
import {
  analyseReconstructionPackage,
  type ReconAnalysis,
  type SourceFile
} from "../../src/lib/historical-import";
import type { Actor } from "../../src/lib/permissions";

const FIXTURE_DIR = join(process.cwd(), "tests/fixtures/recon-package");
const FAILURE_FUNCTION = "rhema_test_fail_import_audit_fn";
const FAILURE_TRIGGER = "rhema_test_fail_import_audit_trg";

let admin: Actor;
let manager: Actor;
let marketing: Actor;
let executive: Actor;
let analysis: ReconAnalysis;
let batchId = "";

function files(): SourceFile[] {
  return readdirSync(FIXTURE_DIR)
    .filter((name) => /\.(csv|md)$/i.test(name))
    .map((name) => ({ name, bytes: readFileSync(join(FIXTURE_DIR, name)) }));
}

async function installAuditFailure() {
  await prisma.$executeRawUnsafe(
    `CREATE OR REPLACE FUNCTION ${FAILURE_FUNCTION}() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'simulated import audit failure'; END; $$ LANGUAGE plpgsql;`
  );
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${FAILURE_TRIGGER} ON "AuditEvent";`);
  await prisma.$executeRawUnsafe(
    `CREATE TRIGGER ${FAILURE_TRIGGER} BEFORE INSERT ON "AuditEvent" FOR EACH ROW EXECUTE FUNCTION ${FAILURE_FUNCTION}();`
  );
}

async function removeAuditFailure() {
  await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${FAILURE_TRIGGER} ON "AuditEvent";`);
  await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${FAILURE_FUNCTION}();`);
}

async function operationalCounts() {
  return {
    units: await prisma.aquacultureUnit.count(),
    cycles: await prisma.aquacultureCycle.count(),
    cohorts: await prisma.fishCohort.count(),
    mortality: await prisma.mortalityRecord.count(),
    observations: await prisma.aquacultureObservation.count(),
    incidents: await prisma.aquacultureIncident.count(),
    recounts: await prisma.aquacultureCohortRecount.count(),
    inspections: await prisma.aquacultureInspection.count(),
    feeding: await prisma.aquacultureFeedingEvent.count(),
    treatments: await prisma.aquacultureTreatment.count()
  };
}

before(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for the atomicity tests.");
  execFileSync("npx", ["prisma", "migrate", "reset", "--force", "--skip-generate", "--skip-seed"], {
    env: process.env,
    stdio: "pipe"
  });

  const org = await prisma.organisation.create({ data: { name: "Import Test Farm", currency: "NGN" } });
  const adminUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Import Admin",
      email: "import-admin@test.local",
      passwordHash: "not-used-in-tests",
      role: "ADMIN",
      canAccessRecipes: true,
      canAccessFinance: true
    }
  });
  const managerUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Import Manager",
      email: "import-manager@test.local",
      passwordHash: "not-used-in-tests",
      role: "OPERATIONS_MANAGER"
    }
  });
  const marketingUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Import Marketing",
      email: "import-marketing@test.local",
      passwordHash: "not-used-in-tests",
      role: "MARKETING"
    }
  });
  const executiveUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Import Executive",
      email: "import-executive@test.local",
      passwordHash: "not-used-in-tests",
      role: "EXECUTIVE"
    }
  });

  admin = {
    id: adminUser.id,
    orgId: adminUser.orgId,
    name: adminUser.name,
    role: "ADMIN",
    canAccessRecipes: true,
    canAccessFinance: true
  };
  manager = {
    id: managerUser.id,
    orgId: managerUser.orgId,
    name: managerUser.name,
    role: "OPERATIONS_MANAGER",
    canAccessRecipes: false,
    canAccessFinance: false
  };
  marketing = {
    id: marketingUser.id,
    orgId: marketingUser.orgId,
    name: marketingUser.name,
    role: "MARKETING",
    canAccessRecipes: false,
    canAccessFinance: false
  };
  executive = {
    id: executiveUser.id,
    orgId: executiveUser.orgId,
    name: executiveUser.name,
    role: "EXECUTIVE",
    canAccessRecipes: false,
    canAccessFinance: false
  };

  analysis = analyseReconstructionPackage(files());
});

after(async () => {
  await removeAuditFailure();
  await prisma.$disconnect();
});

test("a failed preview leaves neither batch nor staging items", async () => {
  await installAuditFailure();
  await assert.rejects(historical.previewHistoricalImport(manager, { packageName: "fixture.zip", files: files() }));
  await removeAuditFailure();

  assert.equal(await prisma.historicalImportBatch.count({ where: { sourceChecksum: analysis.sourceChecksum } }), 0);
  assert.equal(await prisma.historicalImportItem.count(), 0);
});

test("preview requires ops:write; approval and execution require ADMIN", async () => {
  await assert.rejects(
    historical.previewHistoricalImport(marketing, { packageName: "fixture.zip", files: files() }),
    /permission/i
  );

  const preview = await historical.previewHistoricalImport(manager, { packageName: "fixture.zip", files: files() });
  batchId = preview.batch.id;
  assert.equal(preview.batch.status, "PREVIEWED");
  assert.equal(preview.batch.recordCount, 79);
  assert.equal(await prisma.historicalImportItem.count({ where: { batchId } }), 79);

  await assert.rejects(historical.approveHistoricalImport(manager, batchId), /permission/i);
  await assert.rejects(historical.approveHistoricalImport(marketing, batchId), /permission/i);
  await assert.rejects(historical.executeHistoricalImport(manager, batchId), /permission/i);

  const approved = await historical.approveHistoricalImport(admin, batchId);
  assert.equal(approved.status, "APPROVED");

  const audit = await prisma.auditEvent.findFirst({
    where: { action: "historical_import.approve", entityId: batchId }
  });
  assert.ok(audit);
});

test("the same package is not previewed twice", async () => {
  const again = await historical.previewHistoricalImport(manager, { packageName: "fixture.zip", files: files() });
  assert.equal(again.reused, true);
  assert.equal(again.batch.id, batchId);
  assert.equal(await prisma.historicalImportItem.count({ where: { batchId } }), 79);
  assert.equal(await prisma.historicalImportBatch.count({ where: { sourceChecksum: analysis.sourceChecksum } }), 1);
});

test("execution before approval is rejected", async () => {
  const modified = files().map((file) =>
    file.name === "PHASE2_REPORT.md" ? { ...file, bytes: Buffer.from("# modified fixture\n") } : file
  );
  const second = await historical.previewHistoricalImport(manager, { packageName: "fixture-2.zip", files: modified });
  await assert.rejects(historical.executeHistoricalImport(admin, second.batch.id), /approved/i);
  await prisma.historicalImportBatch.delete({ where: { id: second.batch.id } });
});

test("a failed execution leaves the batch approved and creates no archive rows", async () => {
  await installAuditFailure();
  await assert.rejects(historical.executeHistoricalImport(admin, batchId));
  await removeAuditFailure();

  assert.equal(await prisma.historicalReconstructionRecord.count(), 0);
  const batch = await prisma.historicalImportBatch.findUnique({ where: { id: batchId } });
  assert.equal(batch?.status, "APPROVED");
});

test("execution archives all 79 records and never touches operational tables", async () => {
  const beforeCounts = await operationalCounts();
  const result = await historical.executeHistoricalImport(admin, batchId);

  assert.equal(result.accepted, 79);
  assert.equal(result.skipped, 0);
  assert.equal(await prisma.historicalReconstructionRecord.count(), 79);
  assert.deepEqual(await operationalCounts(), beforeCounts);

  const batch = await prisma.historicalImportBatch.findUnique({ where: { id: batchId } });
  assert.equal(batch?.status, "EXECUTED");

  const audit = await prisma.auditEvent.findFirst({
    where: { action: "historical_import.execute", entityId: batchId }
  });
  assert.ok(audit);
});

test("re-execution is idempotent", async () => {
  const again = await historical.executeHistoricalImport(admin, batchId);
  assert.equal(again.alreadyExecuted, true);
  assert.equal(again.accepted, 0);
  assert.equal(again.skipped, 79);
  assert.equal(await prisma.historicalReconstructionRecord.count(), 79);
});

test("archive rows preserve classification, provenance and unknown values", async () => {
  const importable = await prisma.historicalReconstructionRecord.findUnique({ where: { importKey: "recon:BAT-005" } });
  assert.equal(importable?.classification, "IMPORTABLE_AFTER_CONFIRMATION");
  assert.equal(importable?.sourceClass, "SUPPLIED_BY_PRAISE");
  assert.equal(importable?.sourceFile, "RECON_01_batches_hatch_cycles.csv");
  assert.equal(importable?.sourceRow, 5);
  assert.equal(importable?.sourceLine, 6);
  assert.equal(importable?.sourceRowHash?.length, 64);
  assert.equal(importable?.importedById, admin.id);

  const conflict = await prisma.historicalReconstructionRecord.findUnique({ where: { importKey: "recon:BAT-002" } });
  assert.equal(conflict?.classification, "CONFLICT_REQUIRES_HUMAN_REVIEW");
  assert.ok(JSON.stringify(conflict?.conflicts).includes("human review"));

  const unknown = await prisma.historicalReconstructionRecord.findUnique({ where: { importKey: "recon:BAT-003" } });
  const source = historical.reconstructionSource(unknown!);
  assert.equal(source.quantity, "");
  assert.equal(source.quantity_status, "unknown");
  assert.equal(unknown?.promotedEntityType, null);

  const loanRecord = await prisma.historicalReconstructionRecord.findUnique({
    where: { importKey: "recon:EVT-009" }
  });
  assert.equal(
    (loanRecord?.sourceData as Record<string, unknown>)._redacted,
    "personal_financial_information"
  );
  assert.ok(!JSON.stringify(loanRecord?.sourceData).toLowerCase().includes("loan"));
});

test("executive and marketing can read the archive but cannot mutate it", async () => {
  const executivePackages = await historical.listArchivePackages(executive);
  assert.ok(executivePackages.some((item) => item.id === batchId));
  const executiveRows = await historical.listArchiveRecords(executive, { batchId, limit: 2 });
  assert.equal(executiveRows.records.length, 2);
  await assert.rejects(
    historical.previewHistoricalImport(executive, { packageName: "executive.zip", files: files() }),
    /permission/i
  );
  await assert.rejects(historical.approveHistoricalImport(executive, batchId), /permission/i);
  await assert.rejects(historical.executeHistoricalImport(executive, batchId), /permission/i);

  const marketingPackages = await historical.listArchivePackages(marketing);
  assert.ok(marketingPackages.some((item) => item.id === batchId));
  await assert.rejects(historical.approveHistoricalImport(marketing, batchId), /permission/i);
});

test("a second package with overlapping archive records is rejected atomically", async () => {
  const original = await prisma.historicalImportBatch.findUniqueOrThrow({ where: { id: batchId } });
  const duplicate = await prisma.historicalImportBatch.create({
    data: {
      sourcePackage: "duplicate.zip",
      sourceChecksum: "duplicate-checksum-for-test",
      sourceFiles: original.sourceFiles as object,
      counts: original.counts as object,
      recordCount: original.recordCount,
      status: "APPROVED",
      createdById: manager.id,
      approvedById: admin.id,
      approvedAt: new Date()
    }
  });
  const items = await prisma.historicalImportItem.findMany({ where: { batchId } });
  await prisma.historicalImportItem.createMany({
    data: items.map(({ id: _id, batchId: _batchId, createdAt: _createdAt, ...item }) => ({
      ...item,
      batchId: duplicate.id,
      missingFields: item.missingFields as Prisma.InputJsonValue,
      conflicts: item.conflicts as Prisma.InputJsonValue,
      sourceData: item.sourceData as Prisma.InputJsonValue
    }))
  });

  await assert.rejects(historical.executeHistoricalImport(admin, duplicate.id), /already exist/);
  assert.equal(await prisma.historicalReconstructionRecord.count(), 79);
  assert.equal(
    (await prisma.historicalImportBatch.findUnique({ where: { id: duplicate.id } }))?.status,
    "APPROVED"
  );
  await prisma.historicalImportBatch.delete({ where: { id: duplicate.id } });
});

test("archive read model exposes packages, datasets, locators and audit", async () => {
  const packages = await historical.listArchivePackages(manager);
  assert.ok(packages.some((item) => item.id === batchId && item.status === "EXECUTED"));

  const archivePackage = await historical.getArchivePackage(manager, batchId);
  assert.equal(archivePackage._count.records, 79);
  assert.equal(archivePackage.datasets.find((item) => item.dataset === "batches")?.count, 10);
  assert.equal(archivePackage.sourceClasses.length > 0, true);
  assert.ok(archivePackage.hatches.includes("fixture batch"));

  const batchRows = await historical.listArchiveRecords(manager, { batchId, dataset: "batches", limit: 100 });
  assert.equal(batchRows.total, 10);
  assert.equal(batchRows.records[0].sourceFile, "RECON_01_batches_hatch_cycles.csv");
  assert.equal(batchRows.records[0].sourceRow, 1);

  const hatchRows = await historical.listArchiveRecords(manager, { batchId, hatch: "fixture batch", limit: 100 });
  // EVT-009 and EXP-005 have their personal-finance hatch references redacted.
  assert.equal(hatchRows.total, 77);

  const marketingRows = await historical.listArchiveRecords(marketing, { batchId, limit: 3 });
  assert.equal(marketingRows.records.length, 3);

  const first = batchRows.records[0];
  const detail = await historical.getArchiveRecord(manager, first.id);
  assert.equal(detail.record.reconId, "BAT-001");
  assert.equal(detail.record.sourceFile, "RECON_01_batches_hatch_cycles.csv");
  assert.ok(detail.audit.some((event) => event.action === "historical_import.execute"));
});

test("archive reads require ops:read and reject unknown datasets", async () => {
  const rows = await historical.listHistoricalReconstructionRecords(manager, { limit: 100 });
  assert.equal(rows.length, 79);

  const marketingRows = await historical.listHistoricalReconstructionRecords(marketing, { limit: 5 });
  assert.equal(marketingRows.length, 5);

  await assert.rejects(
    historical.listHistoricalReconstructionRecords(manager, { dataset: "not-a-dataset" }),
    /Unknown reconstruction dataset/
  );
  await assert.rejects(historical.listHistoricalImportBatches(marketing), /permission/i);
});
