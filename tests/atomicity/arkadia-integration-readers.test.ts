import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { assertSafeDatabaseUrl } from "../../src/lib/db/safety.mjs";
import { prisma } from "../../src/lib/db";
import { discover, type ArkadiaPlatformPort } from "../../src/lib/integration/arkadia/discovery";
import { prismaFarmReadPort } from "../../src/lib/integration/arkadia/repository";
import type { ArkadiaClaimIdentity, ArkadiaInstallation, ArkadiaWorkspaceMembership } from "../../src/lib/integration/arkadia/client";
import type { IntegrationResult } from "../../src/lib/integration/arkadia/failures";

/**
 * The integration reader against real PostgreSQL rows.
 *
 * The unit suite proves the mapping rules with a fake port; this file proves the
 * **Prisma reader** those rules sit on: real divisions, real holdings with an
 * unknown quantity, real pending approvals, real division grants. Without it the
 * reader would only be typechecked, and a wrong field or a leaked division would
 * be invisible.
 */

const tag = crypto.randomUUID().slice(0, 8);
const ORG = `org-ark-${tag}`;
const DIV_AQ = `div-aq-${tag}`;
const DIV_RBT = `div-rbt-${tag}`;
const ADMIN_EMAIL = `ark-admin-${tag}@rhema.example`;
const OPS_EMAIL = `ark-ops-${tag}@rhema.example`;
const NOGRANT_EMAIL = `ark-nogrant-${tag}@rhema.example`;

let adminId = "";
let opsId = "";
let noGrantId = "";
let unitId = "";
let cohortId = "";
let snapshotId = "";
let batchId = "";
let unknownHoldingId = "";
let measuredHoldingId = "";

const WORKSPACE: ArkadiaWorkspaceMembership = {
  workspace_id: `ws-${tag}`,
  workspace_type: "ORGANISATION",
  display_name: "Rhema Farms",
  lifecycle: "ACTIVE",
  caller_role: "ADMIN",
  caller_status: "ACTIVE"
};

function platformClient(
  email: string,
  installation: ArkadiaInstallation | null
): ArkadiaPlatformPort {
  const subject: ArkadiaClaimIdentity = {
    subject_ref: `firebase:${tag}`,
    provider: "firebase",
    email,
    email_verified: true
  };
  return {
    async getIdentity(): Promise<IntegrationResult<ArkadiaClaimIdentity>> {
      return { ok: true, data: subject, request_id: "req-db" };
    },
    async listWorkspaces() {
      return { ok: true, data: [WORKSPACE], request_id: "req-db" };
    },
    async getInstallation() {
      return { ok: true, data: installation, request_id: "req-db" };
    }
  };
}

const ENABLED: ArkadiaInstallation = {
  installation_id: `inst-${tag}`,
  product_id: "rhema-farm-os",
  state: "ENABLED"
};

/**
 * The suite's other files create the schema as a side effect of their own
 * `migrate reset`; this file sorts before them, so it must not inherit that
 * side effect — it applies the checked-in migrations when the database is empty.
 */
async function ensureSchema() {
  const [row] = await prisma.$queryRawUnsafe<{ present: boolean }[]>(
    `SELECT to_regclass('public."Organisation"') IS NOT NULL AS "present"`
  );
  if (row?.present) return;
  assertSafeDatabaseUrl(process.env.DATABASE_URL);
  execFileSync("npx", ["prisma", "migrate", "deploy"], { env: process.env, stdio: "pipe" });
}

before(async () => {
  assertSafeDatabaseUrl(process.env.DATABASE_URL);
  await ensureSchema();
  await prisma.organisation.create({ data: { id: ORG, name: `Rhema Farms ${tag}` } });
  await prisma.division.createMany({
    data: [
      { id: DIV_AQ, orgId: ORG, name: "Aquaculture", code: `AQ${tag}`.toUpperCase() },
      { id: DIV_RBT, orgId: ORG, name: "Rabbitry", code: `RBT${tag}`.toUpperCase() }
    ]
  });
  const users = await Promise.all([
    prisma.user.create({
      data: { orgId: ORG, name: "Admin", email: ADMIN_EMAIL, passwordHash: "x", role: "ADMIN" }
    }),
    prisma.user.create({
      data: { orgId: ORG, name: "Ops", email: OPS_EMAIL, passwordHash: "x", role: "OPERATIONS_MANAGER" }
    }),
    prisma.user.create({
      data: { orgId: ORG, name: "No Grant", email: NOGRANT_EMAIL, passwordHash: "x", role: "MARKETING" }
    })
  ]);
  [adminId, opsId, noGrantId] = users.map((user) => user.id);
  await prisma.divisionAccess.create({ data: { userId: opsId, divisionId: DIV_AQ, level: "MANAGE" } });

  const unit = await prisma.aquacultureUnit.create({
    data: { divisionId: DIV_AQ, name: `Pond ${tag}`, type: "POND" }
  });
  unitId = unit.id;
  const cohort = await prisma.aquacultureStockCohort.create({
    data: {
      id: `aqua-cohort-${tag}`,
      divisionId: DIV_AQ,
      label: `Cohort ${tag}`,
      stage: "JUVENILE",
      // A declared class this vocabulary does not contain: it must not be promoted.
      provenance: { source_class: "AI_INFERENCE_FROM_PHOTO", source: { description: "photo estimate" } }
    }
  });
  cohortId = cohort.id;
  const snapshot = await prisma.aquacultureHoldingsSnapshot.create({
    data: {
      id: `aqua-snapshot-${tag}`,
      divisionId: DIV_AQ,
      asOf: new Date("2026-12-02T00:00:00.000Z"),
      verification: "UNVERIFIED",
      source: { description: "morning count", reportedBy: "Praise" }
    }
  });
  snapshotId = snapshot.id;
  const measured = await prisma.aquacultureHolding.create({
    data: {
      id: `hold-measured-${tag}`,
      snapshotId,
      unitId,
      cohortId,
      state: "PRESENT",
      quantity: 1200,
      quantityStatus: "CONFIRMED"
    }
  });
  measuredHoldingId = measured.id;
  const unknown = await prisma.aquacultureHolding.create({
    data: {
      id: `hold-unknown-${tag}`,
      snapshotId,
      unitId,
      state: "UNKNOWN",
      quantity: null,
      quantityStatus: "UNKNOWN"
    }
  });
  unknownHoldingId = unknown.id;

  const batch = await prisma.productionBatch.create({
    data: {
      divisionId: DIV_AQ,
      batchCode: `BATCH-${tag}`,
      status: "PLANNED",
      responsibleUserId: adminId
    }
  });
  batchId = batch.id;

  await prisma.litter.create({
    data: {
      divisionId: DIV_RBT,
      bornAt: new Date("2026-11-20T00:00:00.000Z"),
      totalBorn: 8,
      bornAlive: 7
    }
  });

  await prisma.task.createMany({
    data: [
      { divisionId: DIV_AQ, title: `Recount pond ${tag}`, status: "OPEN", createdById: adminId },
      { divisionId: DIV_RBT, title: `Weigh kits ${tag}`, status: "OPEN", createdById: adminId }
    ]
  });

  await prisma.asset.create({
    data: {
      divisionId: DIV_AQ,
      name: `Borehole pump ${tag}`,
      category: "EQUIPMENT",
      ownerType: "UNKNOWN",
      verificationStatus: "PENDING"
    }
  });

  await prisma.auditEvent.create({
    data: {
      actorId: adminId,
      action: "holdings.record",
      entityType: "AquacultureHoldingsSnapshot",
      entityId: snapshotId,
      divisionId: DIV_AQ
    }
  });

  await prisma.dailyReport.create({
    data: {
      divisionId: DIV_AQ,
      authorId: adminId,
      reportDate: new Date("2026-12-02T00:00:00.000Z"),
      status: "SUBMITTED"
    }
  });
});

after(async () => {
  await prisma.auditEvent.deleteMany({ where: { actorId: { in: [adminId, opsId, noGrantId] } } });
  await prisma.dailyReport.deleteMany({ where: { authorId: { in: [adminId, opsId, noGrantId] } } });
  await prisma.task.deleteMany({ where: { createdById: { in: [adminId, opsId, noGrantId] } } });
  await prisma.asset.deleteMany({ where: { divisionId: { in: [DIV_AQ, DIV_RBT] } } });
  await prisma.productionBatch.deleteMany({ where: { divisionId: { in: [DIV_AQ, DIV_RBT] } } });
  await prisma.litter.deleteMany({ where: { divisionId: { in: [DIV_AQ, DIV_RBT] } } });
  await prisma.aquacultureHolding.deleteMany({ where: { snapshotId } });
  await prisma.aquacultureStockCohort.deleteMany({ where: { id: cohortId } });
  await prisma.aquacultureHoldingsSnapshot.deleteMany({ where: { id: snapshotId } });
  await prisma.aquacultureUnit.deleteMany({ where: { id: unitId } });
  await prisma.divisionAccess.deleteMany({ where: { userId: { in: [adminId, opsId, noGrantId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [adminId, opsId, noGrantId] } } });
  await prisma.division.deleteMany({ where: { orgId: ORG } });
  await prisma.organisation.deleteMany({ where: { id: ORG } });
  await prisma.$disconnect();
});

test("the real reader projects a farm organisation into the universal vocabulary", async () => {
  const result = await discover({ client: platformClient(ADMIN_EMAIL, ENABLED), port: prismaFarmReadPort }, "token");
  assert.equal(result.ok, true, result.ok ? "" : `${result.code}`);
  if (!result.ok) return;

  assert.equal(result.data.organisation.farm_org_id, ORG);
  assert.equal(result.data.organisation.workspace_id, WORKSPACE.workspace_id);
  assert.equal(result.data.identity.farm_user_id, adminId);
  assert.equal(result.data.identity.universal_role, "ADMIN");
  assert.equal(result.data.counts.divisions, 2);
  assert.ok(result.data.counts.tasks >= 2);
  assert.ok(result.data.counts.assets >= 1);
  assert.ok(result.data.counts.events >= 1);
  assert.ok(result.data.counts.deliverables >= 1);
});

test("an unmeasured holding is null, not zero, and is not promotable", async () => {
  const result = await discover({ client: platformClient(ADMIN_EMAIL, ENABLED), port: prismaFarmReadPort }, "token");
  assert.equal(result.ok, true);
  if (!result.ok) return;

  const unknown = result.data.productions.find((entry) => entry.farm_record.id === unknownHoldingId);
  assert.ok(unknown, "the unknown holding must be projected");
  assert.equal(unknown.farm_record.quantity, null);
  assert.notEqual(unknown.farm_record.quantity, 0);
  assert.equal(unknown.farm_record.quantityStatus, "UNKNOWN");
  assert.equal(unknown.provenance.promotable, false);

  const measured = result.data.productions.find((entry) => entry.farm_record.id === measuredHoldingId);
  assert.ok(measured, "the measured holding must be projected");
  assert.equal(measured.farm_record.quantity, 1200);
  assert.equal(measured.farm_record.quantityStatus, "CONFIRMED");
});

test("a planned feed batch has no output quantity and is not promotable", async () => {
  const result = await discover({ client: platformClient(ADMIN_EMAIL, ENABLED), port: prismaFarmReadPort }, "token");
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const batch = result.data.productions.find((entry) => entry.farm_record.id === batchId);
  assert.ok(batch, "the planned batch must be projected");
  assert.equal(batch.farm_record.quantity, null);
  assert.equal(batch.farm_record.quantityStatus, "UNKNOWN");
  assert.equal(batch.provenance.promotable, false);
});

test("an unrecognised declared provenance class stays UNKNOWN in the payload", async () => {
  const result = await discover({ client: platformClient(ADMIN_EMAIL, ENABLED), port: prismaFarmReadPort }, "token");
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const holding = result.data.productions.find((entry) => entry.farm_record.id === measuredHoldingId);
  assert.ok(holding);
  assert.equal(holding.farm_record.sourceClass, "AI_INFERENCE_FROM_PHOTO");
  assert.equal(holding.provenance.class, "UNKNOWN");
  assert.equal(holding.provenance.promotable, false);
});

test("pending human decisions are visible as approvals and cannot be enacted here", async () => {
  const result = await discover({ client: platformClient(ADMIN_EMAIL, ENABLED), port: prismaFarmReadPort }, "token");
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const kinds = result.data.approvals.map((entry) => entry.farm_record.kind);
  assert.ok(kinds.includes("ASSET_VERIFICATION"), kinds.join(","));
  assert.ok(kinds.includes("SNAPSHOT_VERIFICATION"), kinds.join(","));
  assert.ok(result.data.approvals.every((entry) => entry.provenance.promotable === false));
});

test("a division-scoped operator reads only its granted division", async () => {
  const result = await discover({ client: platformClient(OPS_EMAIL, ENABLED), port: prismaFarmReadPort }, "token");
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.deepEqual(result.data.divisions.map((entry) => entry.farm_record.id), [DIV_AQ]);
  const everything = [
    ...result.data.productions,
    ...result.data.tasks,
    ...result.data.assets,
    ...result.data.events,
    ...result.data.deliverables,
    ...result.data.approvals
  ];
  assert.ok(everything.length > 0, "the scoped operator must still see its own division");
  for (const entry of everything) {
    assert.equal(entry.farm_record.divisionId, DIV_AQ, `${entry.universal_entity} escaped the division scope`);
  }
});

test("an operator with no grants reads nothing at all", async () => {
  const result = await discover({ client: platformClient(NOGRANT_EMAIL, ENABLED), port: prismaFarmReadPort }, "token");
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(
    [
      result.data.counts.divisions,
      result.data.counts.productions,
      result.data.counts.tasks,
      result.data.counts.assets,
      result.data.counts.events,
      result.data.counts.deliverables,
      result.data.counts.approvals
    ],
    [0, 0, 0, 0, 0, 0, 0]
  );
});

test("identity binding matches a verified email case-insensitively", async () => {
  const result = await discover(
    { client: platformClient(ADMIN_EMAIL.toUpperCase(), ENABLED), port: prismaFarmReadPort },
    "token"
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.identity.farm_user_id, adminId);
});

test("revocation stops discovery before the reader is used", async () => {
  const revoked: ArkadiaInstallation = { ...ENABLED, state: "REVOKED" };
  const result = await discover({ client: platformClient(ADMIN_EMAIL, revoked), port: prismaFarmReadPort }, "token");
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.code, "PRODUCT_NOT_INSTALLED");
});

test("discovery mutates nothing", async () => {
  const counts = async () => ({
    holdings: await prisma.aquacultureHolding.count({ where: { snapshotId } }),
    batch: await prisma.productionBatch.count({ where: { divisionId: DIV_AQ } }),
    tasks: await prisma.task.count({ where: { divisionId: DIV_AQ } }),
    assets: await prisma.asset.count({ where: { divisionId: DIV_AQ } }),
    events: await prisma.auditEvent.count({ where: { divisionId: DIV_AQ } }),
    reports: await prisma.dailyReport.count({ where: { divisionId: DIV_AQ } })
  });
  const before = await counts();
  const result = await discover({ client: platformClient(ADMIN_EMAIL, ENABLED), port: prismaFarmReadPort }, "token");
  assert.equal(result.ok, true);
  assert.deepEqual(await counts(), before);
});
