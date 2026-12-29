/**
 * Read-only proof that the Rhema Farm OS adapter can reach a running Arkadia One
 * platform and project its own records into the universal vocabulary.
 *
 * This tool performs GET requests only. It does not create, install, revoke,
 * suspend or map anything, and it never prints the bearer token.
 *
 * Usage:
 *   ARKADIA_PLATFORM_BASE_URL=http://127.0.0.1:<port> \
 *   ARKADIA_ID_TOKEN=<platform bearer token for the caller> \
 *   ARKADIA_PROOF_ACTOR_EMAIL=<the Farm account matching that identity> \
 *   npx tsx scripts/arkadia-integration-proof.ts [--json]
 *
 * The platform leg is real: `createArkadiaClient` issues the HTTP requests and
 * `discover` performs the identity binding, workspace resolution and projection.
 * The **Farm database** is supplied by a stand-in port (`--json` output records
 * this), so a run proves the platform integration and the mapping rules, not the
 * Prisma queries; the product's own unit and atomicity suites cover those.
 *
 * Exit status is the verdict: `0` when discovery succeeded, `1` when the adapter
 * refused or the platform failed (the JSON body carries the failure code), `2`
 * when the invocation itself is unusable.
 */
import { createArkadiaClient } from "../src/lib/integration/arkadia/client";
import { discover, type DiscoveryDependencies } from "../src/lib/integration/arkadia/discovery";
import type {
  FarmActorRecord,
  FarmApprovalRecord,
  FarmAssetRecord,
  FarmDeliverableRecord,
  FarmDivision,
  FarmEventRecord,
  FarmOrganisation,
  FarmProductionRecord,
  FarmReadPort,
  FarmScope,
  FarmTaskRecord
} from "../src/lib/integration/arkadia/port";

const ORG_ID = "org-proof";
const ACTOR_ID = "user-proof";

function actorFor(email: string): FarmActorRecord {
  return {
    id: ACTOR_ID,
    orgId: ORG_ID,
    name: "Chief of Operations (proof)",
    email,
    role: "ADMIN",
    isActive: true,
    canAccessRecipes: true,
    canAccessFinance: true,
    divisionAccess: []
  };
}

const ORGANISATION: FarmOrganisation = { id: ORG_ID, name: "Rhema Farms (proof)" };

const DIVISIONS: FarmDivision[] = [
  { id: "div-aqua", code: "AQUA", name: "Aquaculture", isActive: true },
  { id: "div-feed", code: "FEED", name: "Feed Mill", isActive: true }
];

/**
 * Four productions that each carry a different provenance shape, so the run
 * proves the product's provenance rules rather than restating them:
 *
 *  - `prod-unknown` has no measurement evidence: quantity `null`, class UNKNOWN.
 *  - `prod-primary` carries a confirmed count: class PRIMARY_SOURCE.
 *  - `prod-reconstructed` came from the historical import: class RECONSTRUCTED.
 *  - `prod-derived` carries an estimate: class DERIVED.
 */
const PRODUCTIONS: FarmProductionRecord[] = [
  {
    kind: "AQUACULTURE_HOLDING",
    id: "prod-unknown",
    label: "Catfish pond 3",
    divisionId: "div-aqua",
    status: "ACTIVE",
    recordedAt: "2026-12-01T00:00:00.000Z",
    startedAt: "2026-11-01T00:00:00.000Z",
    quantity: null,
    quantityUnit: "kg",
    quantityStatus: "UNKNOWN",
    verification: null,
    sourceClass: null,
    reconstructed: false,
    hasPhotographicEvidence: false
  },
  {
    kind: "FEED_BATCH",
    id: "prod-primary",
    label: "Layer mash batch 118",
    divisionId: "div-feed",
    status: "COMPLETE",
    recordedAt: "2026-12-02T00:00:00.000Z",
    startedAt: "2026-12-02T00:00:00.000Z",
    quantity: 1200,
    quantityUnit: "kg",
    quantityStatus: "CONFIRMED",
    verification: null,
    sourceClass: null,
    reconstructed: false,
    hasPhotographicEvidence: false
  },
  {
    kind: "LITTER",
    id: "prod-reconstructed",
    label: "Broiler litter 2024 (imported)",
    divisionId: "div-feed",
    status: "COMPLETE",
    recordedAt: "2026-12-03T00:00:00.000Z",
    startedAt: null,
    quantity: null,
    quantityUnit: "kg",
    quantityStatus: null,
    verification: null,
    sourceClass: null,
    reconstructed: true,
    hasPhotographicEvidence: false
  },
  {
    kind: "FEED_BATCH",
    id: "prod-derived",
    label: "Fish feed batch 42 (estimated)",
    divisionId: "div-feed",
    status: "ACTIVE",
    recordedAt: "2026-12-04T00:00:00.000Z",
    startedAt: null,
    quantity: 95,
    quantityUnit: "kg",
    quantityStatus: "ESTIMATED",
    verification: null,
    sourceClass: null,
    reconstructed: false,
    hasPhotographicEvidence: false
  }
];

const TASKS: FarmTaskRecord[] = [
  {
    id: "task-1",
    divisionId: "div-aqua",
    title: "Record pond 3 mortality",
    status: "OPEN",
    assignedToId: ACTOR_ID,
    dueAt: "2026-12-10T00:00:00.000Z",
    createdAt: "2026-12-01T00:00:00.000Z"
  }
];

const ASSETS: FarmAssetRecord[] = [
  {
    id: "asset-1",
    name: "Pellet mill A",
    category: "EQUIPMENT",
    divisionId: "div-feed",
    ownerType: "DIVISION",
    verificationStatus: "VERIFIED",
    identifier: "PM-A",
    createdAt: "2026-11-01T00:00:00.000Z"
  }
];

const EVENTS: FarmEventRecord[] = [
  {
    id: "event-1",
    action: "PRODUCTION_RECORDED",
    entityType: "Production",
    entityId: "prod-primary",
    divisionId: "div-feed",
    createdAt: "2026-12-02T00:00:00.000Z"
  }
];

const DELIVERABLES: FarmDeliverableRecord[] = [
  {
    id: "deliverable-1",
    divisionId: "div-aqua",
    reportDate: "2026-12-01T00:00:00.000Z",
    status: "SUBMITTED",
    authorId: ACTOR_ID
  }
];

const APPROVALS: FarmApprovalRecord[] = [
  {
    id: "approval-1",
    kind: "RECONSTRUCTION_CONFIRMATION",
    subjectId: "prod-reconstructed",
    divisionId: "div-feed",
    recordedAt: "2026-12-03T00:00:00.000Z"
  }
];

/** In-memory stand-in for the Farm database, stated in the output. */
function proofPort(actorEmail: string): FarmReadPort {
  const actor = actorFor(actorEmail);
  const inScope = <T extends { divisionId: string | null }>(rows: T[], scope: FarmScope): T[] => {
    const filtered =
      scope.divisionIds === null
        ? rows
        : rows.filter((row) => row.divisionId !== null && scope.divisionIds!.includes(row.divisionId));
    return filtered.slice(0, scope.limit);
  };

  /**
   * A division is not scoped by a `divisionId` column — it is scoped by its own
   * id, and the production reader (`repository.ts`) returns active rows only.
   * Mirroring both keeps the stand-in from reporting a division the real reader
   * would withhold. An empty scope stays empty rather than widening to "all".
   */
  const divisionsInScope = (scope: FarmScope): FarmDivision[] =>
    DIVISIONS.filter(
      (division) =>
        division.isActive && (scope.divisionIds === null || scope.divisionIds.includes(division.id))
    ).slice(0, scope.limit);

  return {
    findActorByVerifiedEmail: async (email) => (email === actorEmail ? actor : null),
    findActorById: async (id) => (id === actor.id ? actor : null),
    readOrganisation: async (orgId) => (orgId === ORG_ID ? ORGANISATION : null),
    readDivisions: async (scope) => divisionsInScope(scope),
    readProductions: async (scope) => inScope(PRODUCTIONS, scope),
    readTasks: async (scope) =>
      TASKS.filter((task) => scope.divisionIds === null || scope.divisionIds.includes(task.divisionId)).slice(
        0,
        scope.limit
      ),
    readAssets: async (scope) => inScope(ASSETS, scope),
    readEvents: async (scope) => inScope(EVENTS, scope),
    readDeliverables: async (scope) =>
      DELIVERABLES.filter((entry) => scope.divisionIds === null || scope.divisionIds.includes(entry.divisionId)).slice(
        0,
        scope.limit
      ),
    readApprovals: async (scope) => inScope(APPROVALS, scope)
  };
}

function requireEnv(name: string): string {
  const value = (process.env[name] ?? "").trim();
  if (!value) {
    console.error(`[proof] ${name} is required.`);
    process.exit(2);
  }
  return value;
}

async function main() {
  const baseUrl = requireEnv("ARKADIA_PLATFORM_BASE_URL");
  const token = requireEnv("ARKADIA_ID_TOKEN");
  const actorEmail = (process.env.ARKADIA_PROOF_ACTOR_EMAIL ?? "").trim();
  const json = process.argv.includes("--json");

  const deps: DiscoveryDependencies = {
    client: createArkadiaClient({ baseUrl }),
    port: proofPort(actorEmail)
  };

  const outcome = await discover(deps, token);

  if (!outcome.ok) {
    if (json) {
      console.log(
        JSON.stringify(
          {
            ok: false,
            error: { code: outcome.code, status: outcome.status, request_id: outcome.request_id },
            product_data_source: "stand-in port (not the Prisma repository)"
          },
          null,
          2
        )
      );
    } else {
      console.error(`[proof] REFUSED: ${outcome.code} (surface status ${outcome.status})`);
    }
    process.exit(1);
  }

  if (json) {
    console.log(
      JSON.stringify(
        {
          ...outcome.data,
          product_data_source: "stand-in port (not the Prisma repository)",
          actor_email_bound: actorEmail.length > 0
        },
        null,
        2
      )
    );
    return;
  }

  console.log(`[proof] contract version ${outcome.data.contract_version} (read_only=${outcome.data.read_only})`);
  console.log(`[proof] subject ${outcome.data.claim.subject_ref} (${outcome.data.claim.provider})`);
  console.log(
    `[proof] workspace ${outcome.data.workspace.workspace_id} ` +
      `installation=${outcome.data.workspace.installation_state} ` +
      `role=${outcome.data.workspace.caller_role}`
  );
  console.log(`[proof] counts ${JSON.stringify(outcome.data.counts)}`);
  console.log(`[proof] request id ${outcome.data.request_id ?? "none"}`);
}

main().catch((error: unknown) => {
  console.error(`[proof] ERROR: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
