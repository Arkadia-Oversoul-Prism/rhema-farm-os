/**
 * Mapping rules between Rhema Farm OS records and the Arkadia One universal
 * vocabulary.
 *
 * Every function here is pure. That is deliberate: the directive's proof set for
 * this adapter is about *mapping*, so the mapping must be executable without a
 * database, and the same functions must be the ones production uses.
 */
import {
  FARM_ROLE_TO_UNIVERSAL_ROLE,
  PROVENANCE_CLASSES,
  UNIVERSAL_ENTITIES,
  type ProvenanceClass,
  type UniversalEntity,
  type UniversalRole
} from "./contract";
import type { ArkadiaClaimIdentity, ArkadiaInstallation, ArkadiaWorkspaceMembership } from "./client";
import { platformFailure, type IntegrationFailure, type IntegrationResult } from "./failures";
import { hasCapability, type Actor, type Capability } from "../../permissions";
import type {
  FarmActorRecord,
  FarmApprovalRecord,
  FarmAssetRecord,
  FarmDeliverableRecord,
  FarmDivision,
  FarmEventRecord,
  FarmProductionRecord,
  FarmRoleName,
  FarmTaskRecord
} from "./port";

/**
 * Org-wide access is the same rule `src/lib/access.ts` applies. It is restated
 * here as a pure predicate so this module and its tests never construct a Prisma
 * client; a source-level guard in the unit tests fails if the two drift.
 */
export function hasOrgWideAccess(role: FarmRoleName): boolean {
  return role === "ADMIN" || role === "EXECUTIVE";
}

/** Capabilities the integration surface may report, all of them read-shaped. */
const REPORTED_CAPABILITIES: Capability[] = [
  "ops:read",
  "sales:read",
  "finance:read",
  "audit:read",
  "reports:read:all"
];

function toActor(record: FarmActorRecord): Actor {
  return {
    id: record.id,
    orgId: record.orgId,
    name: record.name,
    role: record.role,
    canAccessRecipes: record.canAccessRecipes,
    canAccessFinance: record.canAccessFinance
  };
}

export type MappedIdentity = {
  universal_entity: Extract<UniversalEntity, "Person">;
  farm_user_id: string;
  display_name: string;
  email: string;
  role: FarmRoleName;
  universal_role: UniversalRole;
  /** Capabilities this product actually grants the caller, resolved from Farm tables. */
  capabilities: Capability[];
  division_grants: { division_id: string; level: string }[];
  binding: "VERIFIED_EMAIL";
};

/**
 * Binds a *verified* platform subject to a Farm user.
 *
 * The platform asserts `email_verified`; the product asserts the account exists
 * and is active. Both are required, and the binding deliberately refuses to
 * proceed on an unverified claim — an unverified address is an attacker-supplied
 * string, not an identity.
 */
export function bindVerifiedSubject(
  subject: ArkadiaClaimIdentity,
  record: FarmActorRecord | null
): IntegrationResult<MappedIdentity> {
  if (!subject.email_verified || !subject.email) {
    return platformFailure("IDENTITY_UNVERIFIED");
  }
  if (!record) {
    return platformFailure("IDENTITY_UNMAPPED");
  }
  if (!record.isActive) {
    return platformFailure("IDENTITY_INACTIVE");
  }
  const actor = toActor(record);
  return {
    ok: true,
    request_id: null,
    data: {
      universal_entity: "Person",
      farm_user_id: record.id,
      display_name: record.name,
      email: record.email,
      role: record.role,
      universal_role: FARM_ROLE_TO_UNIVERSAL_ROLE[record.role],
      capabilities: REPORTED_CAPABILITIES.filter((capability) => hasCapability(actor, capability)),
      division_grants: record.divisionAccess.map((grant) => ({
        division_id: grant.divisionId,
        level: grant.level
      })),
      binding: "VERIFIED_EMAIL"
    }
  };
}

/**
 * The division scope the caller may read.
 *
 * `null` means every division (org-wide roles). An empty array means none, and it
 * stays empty: the scope is never widened to "all" because a grant list was
 * empty. That is the fail-closed direction for a tenant boundary.
 */
export function divisionScopeFor(record: FarmActorRecord): string[] | null {
  if (hasOrgWideAccess(record.role)) return null;
  return [...new Set(record.divisionAccess.map((grant) => grant.divisionId))];
}

export type WorkspaceBinding = {
  universal_entity: Extract<UniversalEntity, "Workspace">;
  status: "BOUND";
  workspace_id: string;
  display_name: string;
  caller_role: string;
  installation_id: string;
  installation_state: "ENABLED";
  examined_workspaces: number;
};

export type WorkspaceBindingInput = {
  workspaces: ArkadiaWorkspaceMembership[];
  /** Installation state per ORGANISATION workspace id; `null` means "not installed". */
  installations: Map<string, ArkadiaInstallation | null>;
  requestedWorkspaceId?: string | null;
};

function installationFailure(installation: ArkadiaInstallation | null): IntegrationFailure {
  if (installation && installation.state === "SUSPENDED") {
    return platformFailure("PRODUCT_INSTALLATION_SUSPENDED");
  }
  // A revoked installation is history. The live installation no longer exists, so
  // the caller sees the same answer as "never installed" — revocation stops data.
  return platformFailure("PRODUCT_NOT_INSTALLED");
}

/**
 * Resolves the single farm organisation's Arkadia workspace.
 *
 * Farm OS is a single-organisation system, so more than one installed
 * organisation workspace is an *ambiguity this product must refuse*, not a list
 * to pick from: picking silently would cross a tenant boundary on a guess.
 */
export function resolveWorkspaceBinding(input: WorkspaceBindingInput): IntegrationResult<WorkspaceBinding> {
  const organisationWorkspaces = input.workspaces.filter(
    (workspace) => workspace.workspace_type === "ORGANISATION" && workspace.lifecycle === "ACTIVE"
  );

  const requested = input.requestedWorkspaceId ?? null;
  if (requested) {
    const workspace = input.workspaces.find((entry) => entry.workspace_id === requested);
    // Concealment: a workspace the caller cannot see is reported exactly like one
    // that does not exist.
    if (!workspace) return platformFailure("PLATFORM_NOT_FOUND");
    if (workspace.workspace_type !== "ORGANISATION" || workspace.lifecycle !== "ACTIVE") {
      return platformFailure("WORKSPACE_BINDING_ABSENT");
    }
    const installation = input.installations.get(workspace.workspace_id) ?? null;
    if (!installation || installation.state !== "ENABLED") return installationFailure(installation);
    return { ok: true, request_id: null, data: bound(workspace, installation, organisationWorkspaces.length) };
  }

  const installed = organisationWorkspaces.filter(
    (workspace) => input.installations.get(workspace.workspace_id)?.state === "ENABLED"
  );

  if (installed.length === 1) {
    const workspace = installed[0];
    const installation = input.installations.get(workspace.workspace_id) as ArkadiaInstallation;
    return { ok: true, request_id: null, data: bound(workspace, installation, organisationWorkspaces.length) };
  }
  if (installed.length === 0) {
    const suspended = organisationWorkspaces.find(
      (workspace) => input.installations.get(workspace.workspace_id)?.state === "SUSPENDED"
    );
    if (suspended) return platformFailure("PRODUCT_INSTALLATION_SUSPENDED");
    return platformFailure(
      organisationWorkspaces.length === 0 ? "WORKSPACE_BINDING_ABSENT" : "PRODUCT_NOT_INSTALLED"
    );
  }
  return platformFailure("WORKSPACE_BINDING_AMBIGUOUS");
}

function bound(
  workspace: ArkadiaWorkspaceMembership,
  installation: ArkadiaInstallation,
  examined: number
): WorkspaceBinding {
  return {
    universal_entity: "Workspace",
    status: "BOUND",
    workspace_id: workspace.workspace_id,
    display_name: workspace.display_name,
    caller_role: workspace.caller_role,
    installation_id: installation.installation_id,
    installation_state: "ENABLED",
    examined_workspaces: examined
  };
}

export type ProvenanceView = {
  class: ProvenanceClass;
  confirmation: "CONFIRMED" | "PENDING_HUMAN_CONFIRMATION" | "NOT_APPLICABLE";
  /**
   * False means a consumer may not treat this record as confirmed operational
   * data. Derivations, reconstructions and unknowns are not promotable.
   */
  promotable: boolean;
  /** Why the class was chosen, so the decision is auditable rather than implied. */
  basis: string[];
};

export type ProvenanceInput = {
  reconstructed?: boolean;
  sourceClass?: string | null;
  verification?: string | null;
  hasPhotographicEvidence?: boolean;
  quantityStatus?: string | null;
};

const CONFIRMING_VERIFICATIONS = new Set(["USER_CONFIRMED", "INDEPENDENTLY_VERIFIED", "VERIFIED"]);

function isProvenanceClass(value: string | null | undefined): value is ProvenanceClass {
  return typeof value === "string" && (PROVENANCE_CLASSES as readonly string[]).includes(value);
}

/**
 * Classifies a record without inventing provenance.
 *
 * Precedence, highest first: an explicit declaration on the record; a
 * reconstruction that a human has confirmed; a reconstruction; a confirming
 * verification; photographic evidence; an estimate; a confirmed count; unknown.
 * An unrecognised declared class is *not* passed through — it becomes
 * `UNKNOWN`, because emitting a class this vocabulary does not contain would
 * make the platform's provenance distinction meaningless.
 */
export function projectProvenance(input: ProvenanceInput): ProvenanceView {
  const basis: string[] = [];
  let provenanceClass: ProvenanceClass;

  if (isProvenanceClass(input.sourceClass)) {
    provenanceClass = input.sourceClass;
    basis.push(`declared:${input.sourceClass}`);
  } else if (typeof input.sourceClass === "string" && input.sourceClass.length > 0) {
    // An explicit declaration this vocabulary cannot interpret stops here. Falling
    // through would let a confirmed count silently promote a record whose
    // provenance the product itself declined to name.
    provenanceClass = "UNKNOWN";
    basis.push(`unrecognised_declared:${input.sourceClass}`);
  } else if (input.reconstructed === true) {
    provenanceClass = CONFIRMING_VERIFICATIONS.has(input.verification ?? "")
      ? "HUMAN_CONFIRMED"
      : "RECONSTRUCTED";
    basis.push("reconstructed:true");
    if (provenanceClass === "HUMAN_CONFIRMED") basis.push(`verification:${input.verification}`);
  } else if (CONFIRMING_VERIFICATIONS.has(input.verification ?? "")) {
    provenanceClass = "HUMAN_CONFIRMED";
    basis.push(`verification:${input.verification}`);
  } else if (input.hasPhotographicEvidence === true) {
    provenanceClass = "PHOTOGRAPHIC_EVIDENCE";
    basis.push("photographic_evidence:true");
  } else if (input.quantityStatus === "ESTIMATED") {
    provenanceClass = "DERIVED";
    basis.push("quantity_status:ESTIMATED");
  } else if (input.quantityStatus === "CONFIRMED") {
    provenanceClass = "PRIMARY_SOURCE";
    basis.push("quantity_status:CONFIRMED");
  } else {
    provenanceClass = "UNKNOWN";
    basis.push("no_evidence_on_record");
  }

  const confirmation: ProvenanceView["confirmation"] =
    provenanceClass === "HUMAN_CONFIRMED"
      ? "CONFIRMED"
      : provenanceClass === "UNKNOWN" ||
          provenanceClass === "DERIVED" ||
          provenanceClass === "RECONSTRUCTED"
        ? "PENDING_HUMAN_CONFIRMATION"
        : "NOT_APPLICABLE";

  return {
    class: provenanceClass,
    confirmation,
    promotable: confirmation === "CONFIRMED" || confirmation === "NOT_APPLICABLE",
    basis: basis.filter(Boolean)
  };
}

/** A projected record: the universal name, the product's own fields, its provenance. */
export type Projected<TEntity extends UniversalEntity, TRecord> = {
  universal_entity: TEntity;
  farm_record: TRecord;
  provenance: ProvenanceView;
};

export function projectProduction(record: FarmProductionRecord): Projected<"Production", FarmProductionRecord> {
  return {
    universal_entity: "Production",
    farm_record: record,
    provenance: projectProvenance({
      reconstructed: record.reconstructed,
      sourceClass: record.sourceClass,
      verification: record.verification,
      hasPhotographicEvidence: record.hasPhotographicEvidence,
      quantityStatus: record.quantityStatus
    })
  };
}

export function projectTask(record: FarmTaskRecord): Projected<"Task", FarmTaskRecord> {
  return {
    universal_entity: "Task",
    farm_record: record,
    // A task is a plan, not an operational measurement: it has no measurement
    // provenance to preserve, and claiming one would be noise.
    provenance: {
      class: "PRIMARY_SOURCE",
      confirmation: "NOT_APPLICABLE",
      promotable: true,
      basis: ["task_record:no_measurement"]
    }
  };
}

export function projectAsset(record: FarmAssetRecord): Projected<"Asset", FarmAssetRecord> {
  return {
    universal_entity: "Asset",
    farm_record: record,
    provenance: projectProvenance({ verification: record.verificationStatus })
  };
}

export function projectEvent(record: FarmEventRecord): Projected<"Event", FarmEventRecord> {
  return {
    universal_entity: "Event",
    farm_record: record,
    provenance: {
      class: "PRIMARY_SOURCE",
      confirmation: "NOT_APPLICABLE",
      promotable: true,
      basis: ["append_only_audit_event"]
    }
  };
}

export function projectDeliverable(
  record: FarmDeliverableRecord
): Projected<"Deliverable", FarmDeliverableRecord> {
  return {
    universal_entity: "Deliverable",
    farm_record: record,
    provenance: projectProvenance({
      // A submitted report is a primary source; a reviewed one has a human decision
      // recorded against it.
      verification: record.status === "REVIEWED" ? "USER_CONFIRMED" : null,
      quantityStatus: record.status === "REVIEWED" ? null : "CONFIRMED"
    })
  };
}

export function projectApproval(
  record: FarmApprovalRecord
): Projected<"Approval", FarmApprovalRecord> {
  return {
    universal_entity: "Approval",
    farm_record: record,
    // An approval is recorded but not made. It is explicitly not promotable.
    provenance: {
      class: "UNKNOWN",
      confirmation: "PENDING_HUMAN_CONFIRMATION",
      promotable: false,
      basis: ["human_authority_not_yet_exercised"]
    }
  };
}

export function projectDivision(record: FarmDivision): { universal_entity: "Resource"; farm_record: FarmDivision } {
  // A division is an operating scope inside the workspace, not a workspace of its
  // own: it is reported as a Resource so the platform can see the shape without
  // being able to address it as a tenant.
  return { universal_entity: "Resource", farm_record: record };
}

export const PROJECTED_UNIVERSAL_ENTITIES: UniversalEntity[] = [
  "Organisation",
  "Workspace",
  "Person",
  "Production",
  "Task",
  "Asset",
  "Event",
  "Deliverable",
  "Approval",
  "Resource"
];
