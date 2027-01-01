import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { discover, type ArkadiaPlatformPort, type DiscoveryDependencies } from "../../src/lib/integration/arkadia/discovery";
import { handleDiscovery, handleHealth } from "../../src/lib/integration/arkadia/handler";
import type { ArkadiaClaimIdentity, ArkadiaInstallation, ArkadiaWorkspaceMembership } from "../../src/lib/integration/arkadia/client";
import type {
  FarmActorRecord,
  FarmApprovalRecord,
  FarmAssetRecord,
  FarmDeliverableRecord,
  FarmDivision,
  FarmEventRecord,
  FarmProductionRecord,
  FarmReadPort,
  FarmScope,
  FarmTaskRecord
} from "../../src/lib/integration/arkadia/port";
import type { IntegrationResult } from "../../src/lib/integration/arkadia/failures";

const ORG = "org-1";

const subject = (over: Partial<ArkadiaClaimIdentity> = {}): ArkadiaClaimIdentity => ({
  subject_ref: "firebase:abc",
  provider: "firebase",
  email: "ops@rhema.example",
  email_verified: true,
  ...over
});

const actor = (over: Partial<FarmActorRecord> = {}): FarmActorRecord => ({
  id: "user-1",
  orgId: ORG,
  name: "Chief of Operations",
  email: "ops@rhema.example",
  role: "ADMIN",
  isActive: true,
  canAccessRecipes: false,
  canAccessFinance: false,
  divisionAccess: [],
  ...over
});

const orgWorkspace = (id = "ws-org", over: Partial<ArkadiaWorkspaceMembership> = {}): ArkadiaWorkspaceMembership => ({
  workspace_id: id,
  workspace_type: "ORGANISATION",
  display_name: "Rhema Farms",
  lifecycle: "ACTIVE",
  caller_role: "ADMIN",
  caller_status: "ACTIVE",
  ...over
});

const install = (state: string): ArkadiaInstallation => ({
  installation_id: `inst-${state}`,
  product_id: "rhema-farm-os",
  state
});

type Harness = {
  deps: DiscoveryDependencies;
  portCalls: { method: string; scope: FarmScope }[];
  clientCalls: string[];
};

type HarnessOptions = {
  identity?: IntegrationResult<ArkadiaClaimIdentity>;
  workspaces?: ArkadiaWorkspaceMembership[];
  installations?: Record<string, ArkadiaInstallation | null>;
  actorRecord?: FarmActorRecord | null;
};

const DIVISIONS: FarmDivision[] = [
  { id: "div-fish", code: "FISH", name: "Aquaculture", isActive: true },
  { id: "div-rabbit", code: "RABBIT", name: "Rabbitry", isActive: true }
];

function productions(): FarmProductionRecord[] {
  return [
    {
      kind: "AQUACULTURE_HOLDING",
      id: "hold-1",
      label: "Pond A / Cohort 1",
      divisionId: "div-fish",
      status: "PRESENT",
      recordedAt: "2026-12-02T00:00:00.000Z",
      startedAt: null,
      quantity: 1200,
      quantityUnit: "fish",
      quantityStatus: "CONFIRMED",
      verification: "UNVERIFIED",
      sourceClass: null,
      reconstructed: false,
      hasPhotographicEvidence: false
    },
    {
      kind: "AQUACULTURE_HOLDING",
      id: "hold-2",
      label: "Pond B / Cohort 2",
      divisionId: "div-fish",
      status: "PRESENT",
      recordedAt: "2026-12-01T00:00:00.000Z",
      startedAt: null,
      // Nobody counted this pond. It is not zero.
      quantity: null,
      quantityUnit: "fish",
      quantityStatus: "UNKNOWN",
      verification: "UNVERIFIED",
      sourceClass: "AI_INFERENCE_FROM_PHOTO",
      reconstructed: false,
      hasPhotographicEvidence: false
    },
    {
      kind: "LITTER",
      id: "litter-1",
      label: "litter 2026-11-20",
      divisionId: "div-rabbit",
      status: "BORN",
      recordedAt: "2026-11-20T00:00:00.000Z",
      startedAt: "2026-11-20T00:00:00.000Z",
      quantity: 7,
      quantityUnit: "animals",
      quantityStatus: "CONFIRMED",
      verification: null,
      sourceClass: null,
      reconstructed: false,
      hasPhotographicEvidence: false
    }
  ];
}

const TASKS: FarmTaskRecord[] = [
  {
    id: "task-1",
    divisionId: "div-fish",
    title: "Recount Pond B",
    status: "OPEN",
    assignedToId: "user-1",
    dueAt: "2026-12-05T00:00:00.000Z",
    createdAt: "2026-12-01T00:00:00.000Z"
  },
  {
    id: "task-2",
    divisionId: "div-rabbit",
    title: "Weigh kits",
    status: "OPEN",
    assignedToId: "user-2",
    dueAt: null,
    createdAt: "2026-12-01T00:00:00.000Z"
  }
];

const ASSETS: FarmAssetRecord[] = [
  {
    id: "asset-1",
    name: "Borehole pump",
    category: "EQUIPMENT",
    divisionId: "div-fish",
    ownerType: "UNKNOWN",
    verificationStatus: "PENDING",
    identifier: null,
    createdAt: "2026-11-01T00:00:00.000Z"
  }
];

const EVENTS: FarmEventRecord[] = [
  {
    id: "evt-1",
    action: "holdings.record",
    entityType: "AquacultureHoldingsSnapshot",
    entityId: "snap-1",
    divisionId: "div-fish",
    createdAt: "2026-12-02T00:00:00.000Z"
  }
];

const DELIVERABLES: FarmDeliverableRecord[] = [
  { id: "report-1", divisionId: "div-fish", reportDate: "2026-12-02T00:00:00.000Z", status: "SUBMITTED", authorId: "user-1" }
];

const APPROVALS: FarmApprovalRecord[] = [
  {
    id: "asset-1",
    kind: "ASSET_VERIFICATION",
    subjectId: "asset-1",
    divisionId: "div-fish",
    recordedAt: "2026-11-01T00:00:00.000Z"
  }
];

/** In scope when the caller is org-wide (`null`) or the record's division is granted. */
function inScope(scope: FarmScope, divisionId: string | null): boolean {
  if (scope.divisionIds === null) return true;
  return divisionId !== null && scope.divisionIds.includes(divisionId);
}

function harness(options: HarnessOptions = {}): Harness {
  const portCalls: { method: string; scope: FarmScope }[] = [];
  const clientCalls: string[] = [];
  const installations = options.installations ?? { "ws-org": install("ENABLED") };
  const workspaces = options.workspaces ?? [orgWorkspace()];
  const actorRecord = options.actorRecord === undefined ? actor() : options.actorRecord;

  const client: ArkadiaPlatformPort = {
    async getIdentity() {
      clientCalls.push("getIdentity");
      return options.identity ?? { ok: true, data: subject(), request_id: "req-1" };
    },
    async listWorkspaces() {
      clientCalls.push("listWorkspaces");
      return { ok: true, data: workspaces, request_id: "req-1" };
    },
    async getInstallation(_token: string, workspaceId: string) {
      clientCalls.push(`getInstallation:${workspaceId}`);
      return { ok: true, data: installations[workspaceId] ?? null, request_id: "req-1" };
    }
  };

  const record = <T>(method: string, scope: FarmScope, rows: T[]): T[] => {
    portCalls.push({ method, scope });
    return rows;
  };

  const port: FarmReadPort = {
    async findActorByVerifiedEmail() {
      portCalls.push({ method: "findActorByVerifiedEmail", scope: { orgId: "", divisionIds: null, limit: 0 } });
      return actorRecord;
    },
    async findActorById() {
      return actorRecord;
    },
    async readOrganisation() {
      portCalls.push({ method: "readOrganisation", scope: { orgId: ORG, divisionIds: null, limit: 0 } });
      return { id: ORG, name: "Rhema Farms" };
    },
    async readDivisions(scope) {
      return record("readDivisions", scope, DIVISIONS.filter((row) => inScope(scope, row.id)));
    },
    async readProductions(scope) {
      return record("readProductions", scope, productions().filter((row) => inScope(scope, row.divisionId)));
    },
    async readTasks(scope) {
      return record("readTasks", scope, TASKS.filter((row) => inScope(scope, row.divisionId)));
    },
    async readAssets(scope) {
      return record("readAssets", scope, ASSETS.filter((row) => inScope(scope, row.divisionId)));
    },
    async readEvents(scope) {
      return record("readEvents", scope, EVENTS.filter((row) => inScope(scope, row.divisionId)));
    },
    async readDeliverables(scope) {
      return record("readDeliverables", scope, DELIVERABLES.filter((row) => inScope(scope, row.divisionId)));
    },
    async readApprovals(scope) {
      return record("readApprovals", scope, APPROVALS.filter((row) => inScope(scope, row.divisionId)));
    }
  };

  return { deps: { client, port }, portCalls, clientCalls };
}

const methods = (harnessed: Harness) => harnessed.portCalls.map((call) => call.method).sort();

describe("discovery authorization and mapping", () => {
  test("no bearer token is unauthorized before any call", async () => {
    const h = harness();
    const result = await discover(h.deps, null);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PLATFORM_UNAUTHORIZED");
    assert.deepEqual(h.clientCalls, []);
    assert.deepEqual(h.portCalls, []);
  });

  test("a platform identity failure is passed through, not converted", async () => {
    const h = harness({
      identity: { ok: false, code: "PLATFORM_UNAUTHORIZED", status: 401, platform_code: null, request_id: null }
    });
    const result = await discover(h.deps, "token");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PLATFORM_UNAUTHORIZED");
    assert.deepEqual(h.portCalls, []);
  });

  test("an unverified email is refused before any product lookup", async () => {
    const h = harness({ identity: { ok: true, data: subject({ email_verified: false }), request_id: "r" } });
    const result = await discover(h.deps, "token");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "IDENTITY_UNVERIFIED");
    assert.deepEqual(h.portCalls, [], "an unverified claim must never be matched against a real account");
  });

  test("a verified subject with no farm account is unmapped", async () => {
    const h = harness({ actorRecord: null });
    const result = await discover(h.deps, "token");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "IDENTITY_UNMAPPED");
  });

  test("an inactive account is refused", async () => {
    const h = harness({ actorRecord: actor({ isActive: false }) });
    const result = await discover(h.deps, "token");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "IDENTITY_INACTIVE");
  });

  test("a revoked installation stops discovery before any domain read", async () => {
    const h = harness({ installations: { "ws-org": install("REVOKED") } });
    const result = await discover(h.deps, "token");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PRODUCT_NOT_INSTALLED");
    assert.ok(
      !methods(h).some((name) => name.startsWith("read") && name !== "readOrganisation"),
      `revocation must stop domain reads, saw ${methods(h).join(",")}`
    );
  });

  test("a suspended installation is forbidden, not missing", async () => {
    const h = harness({ installations: { "ws-org": install("SUSPENDED") } });
    const result = await discover(h.deps, "token");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PRODUCT_INSTALLATION_SUSPENDED");
  });

  test("two installed organisation workspaces are ambiguous", async () => {
    const h = harness({
      workspaces: [orgWorkspace("ws-a"), orgWorkspace("ws-b")],
      installations: { "ws-a": install("ENABLED"), "ws-b": install("ENABLED") }
    });
    const result = await discover(h.deps, "token");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "WORKSPACE_BINDING_AMBIGUOUS");
  });

  test("a membership list beyond the bounded fan-out is refused rather than truncated", async () => {
    const workspaces = Array.from({ length: 26 }, (_unused, index) => orgWorkspace(`ws-${index}`));
    const installations: Record<string, ArkadiaInstallation | null> = {};
    for (const workspace of workspaces) installations[workspace.workspace_id] = install("ENABLED");
    const h = harness({ workspaces, installations });
    const result = await discover(h.deps, "token");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "WORKSPACE_BINDING_AMBIGUOUS");
  });

  test("a caller cannot select a workspace they are not a member of", async () => {
    const h = harness();
    const result = await discover(h.deps, "token", { requestedWorkspaceId: "ws-not-mine" });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PLATFORM_NOT_FOUND");
    assert.ok(!methods(h).includes("readProductions"));
  });
});

describe("discovery payload", () => {
  test("an org-wide caller sees the whole org, mapped into the universal vocabulary", async () => {
    const h = harness();
    const result = await discover(h.deps, "token");
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const data = result.data;

    assert.equal(data.integration, "arkadia-one");
    assert.equal(data.product_id, "rhema-farm-os");
    assert.equal(data.contract_version, "1");
    assert.equal(data.read_only, true);

    assert.deepEqual(data.organisation, {
      universal_entity: "Organisation",
      farm_org_id: ORG,
      display_name: "Rhema Farms",
      workspace_id: "ws-org"
    });
    assert.equal(data.workspace.installation_state, "ENABLED");
    assert.equal(data.identity.universal_entity, "Person");
    assert.equal(data.identity.universal_role, "ADMIN");
    // The platform claim is reported next to the mapping it produced, so a proof
    // can name the subject that was verified rather than only the Farm user.
    assert.equal(data.claim.subject_ref, "firebase:abc");
    assert.equal(data.claim.provider, "firebase");

    assert.equal(data.counts.divisions, 2);
    assert.equal(data.counts.productions, 3);
    assert.equal(data.counts.tasks, 2);
    assert.equal(data.counts.assets, 1);
    assert.equal(data.counts.events, 1);
    assert.equal(data.counts.deliverables, 1);
    assert.equal(data.counts.approvals, 1);

    assert.equal(data.divisions[0].universal_entity, "Resource");
    assert.equal(data.productions[0].universal_entity, "Production");
    assert.equal(data.tasks[0].universal_entity, "Task");
    assert.equal(data.assets[0].universal_entity, "Asset");
    assert.equal(data.events[0].universal_entity, "Event");
    assert.equal(data.deliverables[0].universal_entity, "Deliverable");
    assert.equal(data.approvals[0].universal_entity, "Approval");
  });

  test("provenance is preserved and an unknown quantity is null, not zero", async () => {
    const h = harness();
    const result = await discover(h.deps, "token");
    assert.equal(result.ok, true);
    if (!result.ok) return;
    const unknown = result.data.productions.find((entry) => entry.farm_record.id === "hold-2");
    assert.ok(unknown, "the unmeasured holding must be reported");
    assert.equal(unknown.farm_record.quantity, null);
    assert.notEqual(unknown.farm_record.quantity, 0);
    assert.equal(unknown.farm_record.quantityStatus, "UNKNOWN");
    assert.equal(unknown.provenance.class, "UNKNOWN");
    assert.equal(unknown.provenance.promotable, false);
    assert.deepEqual(unknown.provenance.basis, ["unrecognised_declared:AI_INFERENCE_FROM_PHOTO"]);

    const measured = result.data.productions.find((entry) => entry.farm_record.id === "hold-1");
    assert.ok(measured);
    assert.equal(measured.farm_record.quantity, 1200);
    // A snapshot nobody has verified is not promotable even when the count is confirmed.
    assert.equal(measured.provenance.class, "PRIMARY_SOURCE");
    assert.equal(measured.provenance.promotable, true);

    assert.ok(result.data.counts.not_promotable >= 2, "the unknown holding and the pending approval are not promotable");
    assert.deepEqual(Object.keys(result.data.provenance_policy).sort(), [
      "classes",
      "promotable_requires_human_confirmation",
      "unknown_is_not_zero"
    ]);
  });

  test("a division-scoped caller reads only the granted division", async () => {
    const h = harness({
      actorRecord: actor({
        role: "OPERATIONS_MANAGER",
        divisionAccess: [{ divisionId: "div-fish", level: "MANAGE" }]
      })
    });
    const result = await discover(h.deps, "token");
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.data.divisions.map((entry) => entry.farm_record.id), ["div-fish"]);
    assert.ok(result.data.productions.every((entry) => entry.farm_record.divisionId === "div-fish"));
    assert.ok(result.data.tasks.every((entry) => entry.farm_record.divisionId === "div-fish"));
    assert.equal(result.data.counts.tasks, 1);
    for (const call of h.portCalls) {
      if (call.method === "readOrganisation" || call.method === "findActorByVerifiedEmail") continue;
      assert.deepEqual(call.scope.divisionIds, ["div-fish"], `${call.method} must be division-scoped`);
      assert.equal(call.scope.orgId, ORG);
    }
  });

  test("an operator with no grants reads nothing, and the scope is empty rather than org-wide", async () => {
    const h = harness({
      actorRecord: actor({ role: "OPERATIONS_MANAGER", divisionAccess: [] })
    });
    const result = await discover(h.deps, "token");
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.counts.divisions, 0);
    assert.equal(result.data.counts.productions, 0);
    assert.equal(result.data.counts.tasks, 0);
    for (const call of h.portCalls) {
      if (call.method === "readOrganisation" || call.method === "findActorByVerifiedEmail") continue;
      assert.deepEqual(call.scope.divisionIds, [], `${call.method} must fail closed`);
    }
  });

  test("the payload contains no token and no credential", async () => {
    const h = harness();
    const result = await discover(h.deps, "super-secret-token");
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.ok(!JSON.stringify(result.data).includes("super-secret-token"));
    assert.ok(!JSON.stringify(result.data).toLowerCase().includes("bearer"));
  });
});

describe("HTTP surface", () => {
  const request = (headers: Record<string, string> = {}, url = "http://localhost/api/integration/arkadia/discovery") =>
    new Request(url, { headers });

  test("a request without a bearer token is 401 with a machine code", async () => {
    const h = harness();
    const response = await handleDiscovery(request(), h.deps);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "no-store, max-age=0");
    const body = await response.json();
    assert.equal(body.error.code, "PLATFORM_UNAUTHORIZED");
  });

  test("a successful discovery is 200 with a no-store cache policy", async () => {
    const h = harness();
    const response = await handleDiscovery(request({ authorization: "Bearer t" }), h.deps);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store, max-age=0");
    const body = await response.json();
    assert.equal(body.integration.read_only, true);
    assert.equal(body.integration.organisation.workspace_id, "ws-org");
  });

  test("the workspace selector is passed through to the binding", async () => {
    const h = harness();
    const response = await handleDiscovery(
      request({ authorization: "Bearer t" }, "http://localhost/api/integration/arkadia/discovery?workspace_id=ws-not-mine"),
      h.deps
    );
    assert.equal(response.status, 404);
    const body = await response.json();
    assert.equal(body.error.code, "PLATFORM_NOT_FOUND");
  });

  test("a non-bearer authorization header is treated as no token", async () => {
    const h = harness();
    const response = await handleDiscovery(request({ authorization: "Basic abc" }), h.deps);
    assert.equal(response.status, 401);
  });

  test("health reports configuration without performing a request and never echoes credentials", async () => {
    const unconfigured = handleHealth({ baseUrl: "" });
    assert.equal(unconfigured.status, 200);
    const unconfiguredBody = await unconfigured.json();
    assert.equal(unconfiguredBody.status, "NOT_CONFIGURED");
    assert.equal(unconfiguredBody.configured, false);
    assert.equal(unconfiguredBody.mode, "READ_ONLY");

    const configured = await handleHealth({ baseUrl: "https://arkadia.example/api/platform/v1" }).json();
    assert.equal(configured.status, "CONFIGURED");
    assert.equal(configured.platform_origin, "https://arkadia.example");

    const withCredentials = await handleHealth({ baseUrl: "https://user:pass@arkadia.example" }).json();
    assert.equal(withCredentials.status, "NOT_CONFIGURED");
    assert.equal(withCredentials.platform_origin, null);
    assert.ok(!JSON.stringify(withCredentials).includes("pass"));
  });
});
