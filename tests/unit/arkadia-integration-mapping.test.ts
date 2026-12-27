import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  bindVerifiedSubject,
  divisionScopeFor,
  hasOrgWideAccess,
  projectApproval,
  projectProduction,
  projectProvenance,
  resolveWorkspaceBinding
} from "../../src/lib/integration/arkadia/mapping";
import type { ArkadiaClaimIdentity, ArkadiaInstallation, ArkadiaWorkspaceMembership } from "../../src/lib/integration/arkadia/client";
import type { FarmActorRecord, FarmProductionRecord } from "../../src/lib/integration/arkadia/port";

const subject = (over: Partial<ArkadiaClaimIdentity> = {}): ArkadiaClaimIdentity => ({
  subject_ref: "firebase:abc",
  provider: "firebase",
  email: "ops@rhema.example",
  email_verified: true,
  ...over
});

const actor = (over: Partial<FarmActorRecord> = {}): FarmActorRecord => ({
  id: "user-1",
  orgId: "org-1",
  name: "Chief of Operations",
  email: "ops@rhema.example",
  role: "OPERATIONS_MANAGER",
  isActive: true,
  canAccessRecipes: false,
  canAccessFinance: false,
  divisionAccess: [
    { divisionId: "div-fish", level: "MANAGE" },
    { divisionId: "div-rabbit", level: "READ" }
  ],
  ...over
});

const workspace = (over: Partial<ArkadiaWorkspaceMembership> = {}): ArkadiaWorkspaceMembership => ({
  workspace_id: "ws-org",
  workspace_type: "ORGANISATION",
  display_name: "Rhema Farms",
  lifecycle: "ACTIVE",
  caller_role: "MEMBER",
  caller_status: "ACTIVE",
  ...over
});

const installation = (state: string): ArkadiaInstallation => ({
  installation_id: `inst-${state}`,
  product_id: "rhema-farm-os",
  state
});

describe("identity mapping", () => {
  test("an unverified email is refused even when the account exists", () => {
    const result = bindVerifiedSubject(subject({ email_verified: false }), actor());
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "IDENTITY_UNVERIFIED");
  });

  test("a missing email is refused", () => {
    const result = bindVerifiedSubject(subject({ email: null }), actor());
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "IDENTITY_UNVERIFIED");
  });

  test("a verified subject with no farm account is unmapped, not provisioned", () => {
    const result = bindVerifiedSubject(subject(), null);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "IDENTITY_UNMAPPED");
  });

  test("an inactive farm account is refused", () => {
    const result = bindVerifiedSubject(subject(), actor({ isActive: false }));
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "IDENTITY_INACTIVE");
  });

  test("a verified binding reports the farm role, the universal role and real capabilities", () => {
    const result = bindVerifiedSubject(subject(), actor());
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.universal_entity, "Person");
    assert.equal(result.data.role, "OPERATIONS_MANAGER");
    assert.equal(result.data.universal_role, "MEMBER");
    assert.equal(result.data.binding, "VERIFIED_EMAIL");
    assert.deepEqual(result.data.capabilities, ["ops:read", "sales:read"]);
    assert.deepEqual(result.data.division_grants, [
      { division_id: "div-fish", level: "MANAGE" },
      { division_id: "div-rabbit", level: "READ" }
    ]);
  });

  test("capabilities are resolved from the farm role, not from the platform role", () => {
    const marketing = bindVerifiedSubject(subject(), actor({ role: "MARKETING" }));
    const admin = bindVerifiedSubject(subject(), actor({ role: "ADMIN" }));
    assert.equal(marketing.ok, true);
    assert.equal(admin.ok, true);
    if (!marketing.ok || !admin.ok) return;
    assert.deepEqual(marketing.data.capabilities, ["ops:read", "sales:read"]);
    assert.ok(admin.data.capabilities.includes("audit:read"));
    assert.ok(!marketing.data.capabilities.includes("audit:read"));
  });

  test("the universal role never upgrades a farm role", () => {
    const executive = bindVerifiedSubject(subject(), actor({ role: "EXECUTIVE" }));
    assert.equal(executive.ok, true);
    if (!executive.ok) return;
    assert.equal(executive.data.universal_role, "MEMBER");
    assert.ok(!executive.data.capabilities.includes("ops:write"));
  });
});

describe("division scope", () => {
  test("org-wide roles read every division", () => {
    assert.equal(divisionScopeFor(actor({ role: "ADMIN" })), null);
    assert.equal(divisionScopeFor(actor({ role: "EXECUTIVE" })), null);
  });

  test("a granted operator is scoped to the granted divisions, de-duplicated", () => {
    const scope = divisionScopeFor(
      actor({
        divisionAccess: [
          { divisionId: "div-fish", level: "READ" },
          { divisionId: "div-fish", level: "MANAGE" },
          { divisionId: "div-rabbit", level: "READ" }
        ]
      })
    );
    assert.deepEqual(scope, ["div-fish", "div-rabbit"]);
  });

  test("an operator with no grants is scoped to nothing, never widened to everything", () => {
    const scope = divisionScopeFor(actor({ divisionAccess: [] }));
    assert.notEqual(scope, null, "an empty grant list must not become org-wide access");
    assert.deepEqual(scope, []);
  });

  test("the local org-wide rule agrees with src/lib/access.ts", () => {
    // A source-level guard: the duplicated predicate must keep matching the real one.
    const source = readFileSync(path.join(process.cwd(), "src/lib/access.ts"), "utf8");
    const match = source.match(/export function hasOrgWideAccess\(actor: Actor\): boolean \{\s*return ([^;]+);/);
    assert.ok(match, "src/lib/access.ts must still declare hasOrgWideAccess");
    const rule = (match as RegExpMatchArray)[1].replace(/\s+/g, " ");
    assert.equal(rule, 'actor.role === "ADMIN" || actor.role === "EXECUTIVE"');
    assert.equal(hasOrgWideAccess("ADMIN"), true);
    assert.equal(hasOrgWideAccess("EXECUTIVE"), true);
    assert.equal(hasOrgWideAccess("OPERATIONS_MANAGER"), false);
  });
});

describe("workspace binding", () => {
  test("no organisation workspace is an absence, not an empty success", () => {
    const result = resolveWorkspaceBinding({ workspaces: [workspace({ workspace_id: "p", workspace_type: "PERSONAL" })], installations: new Map() });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "WORKSPACE_BINDING_ABSENT");
  });

  test("an enabled installation binds the single organisation workspace", () => {
    const result = resolveWorkspaceBinding({
      workspaces: [workspace()],
      installations: new Map([["ws-org", installation("ENABLED")]])
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.workspace_id, "ws-org");
    assert.equal(result.data.installation_state, "ENABLED");
    assert.equal(result.data.universal_entity, "Workspace");
  });

  test("no installation is not installed", () => {
    const result = resolveWorkspaceBinding({ workspaces: [workspace()], installations: new Map([["ws-org", null]]) });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PRODUCT_NOT_INSTALLED");
  });

  test("a suspended installation is distinguishable from an absent one", () => {
    const result = resolveWorkspaceBinding({
      workspaces: [workspace()],
      installations: new Map([["ws-org", installation("SUSPENDED")]])
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PRODUCT_INSTALLATION_SUSPENDED");
  });

  test("a revoked installation stops discovery exactly like an uninstalled product", () => {
    const result = resolveWorkspaceBinding({
      workspaces: [workspace()],
      installations: new Map([["ws-org", installation("REVOKED")]])
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PRODUCT_NOT_INSTALLED");
  });

  test("two installed organisation workspaces are ambiguous, never a silent pick", () => {
    const result = resolveWorkspaceBinding({
      workspaces: [workspace({ workspace_id: "ws-a", display_name: "A" }), workspace({ workspace_id: "ws-b", display_name: "B" })],
      installations: new Map([
        ["ws-a", installation("ENABLED")],
        ["ws-b", installation("ENABLED")]
      ])
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "WORKSPACE_BINDING_AMBIGUOUS");
  });

  test("a personal workspace with an installation does not compete with the organisation workspace", () => {
    const result = resolveWorkspaceBinding({
      workspaces: [workspace(), workspace({ workspace_id: "ws-personal", workspace_type: "PERSONAL" })],
      installations: new Map([
        ["ws-org", installation("ENABLED")],
        ["ws-personal", installation("ENABLED")]
      ])
    });
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.workspace_id, "ws-org");
  });

  test("an explicitly requested workspace the caller cannot see is concealed as 404", () => {
    const result = resolveWorkspaceBinding({
      workspaces: [workspace()],
      installations: new Map([["ws-org", installation("ENABLED")]]),
      requestedWorkspaceId: "ws-someone-else"
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PLATFORM_NOT_FOUND");
  });

  test("a requested personal workspace cannot be bound", () => {
    const result = resolveWorkspaceBinding({
      workspaces: [workspace({ workspace_id: "ws-personal", workspace_type: "PERSONAL" })],
      installations: new Map([["ws-personal", installation("ENABLED")]]),
      requestedWorkspaceId: "ws-personal"
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "WORKSPACE_BINDING_ABSENT");
  });

  test("a requested workspace without an enabled installation is refused", () => {
    const result = resolveWorkspaceBinding({
      workspaces: [workspace()],
      installations: new Map([["ws-org", installation("SUSPENDED")]]),
      requestedWorkspaceId: "ws-org"
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PRODUCT_INSTALLATION_SUSPENDED");
  });

  test("a suspended workspace lifecycle is out of scope even with an installation", () => {
    const result = resolveWorkspaceBinding({
      workspaces: [workspace({ lifecycle: "SUSPENDED" })],
      installations: new Map([["ws-org", installation("ENABLED")]])
    });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "WORKSPACE_BINDING_ABSENT");
  });
});

describe("provenance is classified, never invented", () => {
  test("a declared class is preserved", () => {
    const view = projectProvenance({ sourceClass: "PHOTOGRAPHIC_EVIDENCE" });
    assert.equal(view.class, "PHOTOGRAPHIC_EVIDENCE");
  });

  test("an unrecognised declared class degrades to UNKNOWN and is not promotable", () => {
    const view = projectProvenance({ sourceClass: "AI_INFERENCE_FROM_PHOTO" });
    assert.equal(view.class, "UNKNOWN");
    assert.equal(view.promotable, false);
    assert.deepEqual(view.basis, ["unrecognised_declared:AI_INFERENCE_FROM_PHOTO"]);
  });

  test("an unrecognised declared class is not rescued by a confirmed quantity", () => {
    const view = projectProvenance({ sourceClass: "AI_INFERENCE_FROM_PHOTO", quantityStatus: "CONFIRMED" });
    assert.equal(view.class, "UNKNOWN");
    assert.equal(view.promotable, false);
    assert.deepEqual(view.basis, ["unrecognised_declared:AI_INFERENCE_FROM_PHOTO"]);
  });

  test("a reconstruction does not become confirmed without a human decision", () => {
    const view = projectProvenance({ reconstructed: true });
    assert.equal(view.class, "RECONSTRUCTED");
    assert.equal(view.confirmation, "PENDING_HUMAN_CONFIRMATION");
    assert.equal(view.promotable, false);
  });

  test("a reconstruction a human confirmed is confirmed", () => {
    const view = projectProvenance({ reconstructed: true, verification: "USER_CONFIRMED" });
    assert.equal(view.class, "HUMAN_CONFIRMED");
    assert.equal(view.promotable, true);
  });

  test("an estimate is derived, a confirmed count is a primary source", () => {
    assert.equal(projectProvenance({ quantityStatus: "ESTIMATED" }).class, "DERIVED");
    assert.equal(projectProvenance({ quantityStatus: "ESTIMATED" }).promotable, false);
    assert.equal(projectProvenance({ quantityStatus: "CONFIRMED" }).class, "PRIMARY_SOURCE");
    assert.equal(projectProvenance({ quantityStatus: "CONFIRMED" }).promotable, true);
  });

  test("no evidence at all is UNKNOWN", () => {
    const view = projectProvenance({});
    assert.equal(view.class, "UNKNOWN");
    assert.deepEqual(view.basis, ["no_evidence_on_record"]);
  });

  test("every class the projection can emit is in the frozen vocabulary", async () => {
    const { PROVENANCE_CLASSES } = await import("../../src/lib/integration/arkadia/contract");
    const values = [
      projectProvenance({ sourceClass: "NORMALIZED" }),
      projectProvenance({ reconstructed: true }),
      projectProvenance({ verification: "VERIFIED" }),
      projectProvenance({ hasPhotographicEvidence: true }),
      projectProvenance({ quantityStatus: "ESTIMATED" }),
      projectProvenance({ quantityStatus: "CONFIRMED" }),
      projectProvenance({})
    ].map((view) => view.class);
    for (const value of values) {
      assert.ok((PROVENANCE_CLASSES as readonly string[]).includes(value), `${value} is not in the vocabulary`);
    }
  });
});

describe("unknown is not zero", () => {
  const production = (over: Partial<FarmProductionRecord> = {}): FarmProductionRecord => ({
    kind: "AQUACULTURE_HOLDING",
    id: "h-1",
    label: "Pond A / Cohort 1",
    divisionId: "div-fish",
    status: "PRESENT",
    recordedAt: "2026-12-01T00:00:00.000Z",
    startedAt: null,
    quantity: null,
    quantityUnit: "fish",
    quantityStatus: "UNKNOWN",
    verification: null,
    sourceClass: null,
    reconstructed: false,
    hasPhotographicEvidence: false,
    ...over
  });

  test("an unknown quantity stays null and carries its status", () => {
    const projected = projectProduction(production());
    assert.equal(projected.farm_record.quantity, null);
    assert.notEqual(projected.farm_record.quantity, 0);
    assert.equal(projected.farm_record.quantityStatus, "UNKNOWN");
    assert.equal(projected.provenance.class, "UNKNOWN");
    assert.equal(projected.provenance.promotable, false);
  });

  test("a measured zero and an unknown quantity are different payloads", () => {
    const unknown = projectProduction(production());
    const zero = projectProduction(production({ quantity: 0, quantityStatus: "CONFIRMED" }));
    assert.notDeepEqual(unknown.farm_record.quantity, zero.farm_record.quantity);
    assert.equal(zero.farm_record.quantity, 0);
    assert.equal(zero.provenance.promotable, true);
  });

  test("an approval is never promotable", () => {
    const approval = projectApproval({
      id: "a-1",
      kind: "RECONSTRUCTION_CONFIRMATION",
      subjectId: "r-1",
      divisionId: null,
      recordedAt: "2026-12-01T00:00:00.000Z"
    });
    assert.equal(approval.provenance.promotable, false);
    assert.equal(approval.provenance.confirmation, "PENDING_HUMAN_CONFIRMATION");
  });
});
