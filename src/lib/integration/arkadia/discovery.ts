/**
 * Read-only Arkadia One ↔ Rhema Farm OS discovery.
 *
 * Direction of authority, stated once:
 *  - the platform answers "who is this caller" and "is Farm OS installed in this
 *    workspace";
 *  - this product answers "what may that caller read inside the farm";
 *  - nothing in this flow writes, and nothing in it forwards platform authority.
 */
import {
  ARKADIA_CONTRACT_VERSION,
  ARKADIA_MAX_WORKSPACES,
  ARKADIA_PRODUCT_ID,
  FARM_DISCOVERY_LIMITS,
  PROVENANCE_CLASSES,
  type UniversalEntity
} from "./contract";
import type {
  ArkadiaClaimIdentity,
  ArkadiaInstallation,
  ArkadiaWorkspaceMembership
} from "./client";
import { platformFailure, type IntegrationFailure, type IntegrationResult } from "./failures";
import {
  bindVerifiedSubject,
  divisionScopeFor,
  projectApproval,
  projectAsset,
  projectDeliverable,
  projectDivision,
  projectEvent,
  projectProduction,
  projectTask,
  resolveWorkspaceBinding,
  type MappedIdentity,
  type Projected,
  type WorkspaceBinding
} from "./mapping";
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
} from "./port";

/** The slice of the platform client discovery needs, so tests can supply a fake. */
export interface ArkadiaPlatformPort {
  getIdentity(token: string): Promise<IntegrationResult<ArkadiaClaimIdentity>>;
  listWorkspaces(token: string): Promise<IntegrationResult<ArkadiaWorkspaceMembership[]>>;
  getInstallation(
    token: string,
    workspaceId: string,
    productId: string
  ): Promise<IntegrationResult<ArkadiaInstallation | null>>;
}

export type DiscoveryDependencies = {
  client: ArkadiaPlatformPort;
  port: FarmReadPort;
  limits?: typeof FARM_DISCOVERY_LIMITS;
};

export type IntegrationDiscovery = {
  integration: "arkadia-one";
  product_id: string;
  contract_version: string;
  read_only: true;
  request_id: string | null;
  organisation: {
    universal_entity: Extract<UniversalEntity, "Organisation">;
    farm_org_id: string;
    display_name: string;
    workspace_id: string;
  };
  identity: MappedIdentity;
  /**
   * The platform claim that was verified before the mapping was attempted.
   * Reported alongside the mapping so a proof can name the platform subject it
   * bound, rather than only the Farm user the binding produced.
   */
  claim: ArkadiaClaimIdentity;
  workspace: WorkspaceBinding;
  divisions: { universal_entity: "Resource"; farm_record: FarmDivision }[];
  productions: Projected<"Production", FarmProductionRecord>[];
  tasks: Projected<"Task", FarmTaskRecord>[];
  assets: Projected<"Asset", FarmAssetRecord>[];
  events: Projected<"Event", FarmEventRecord>[];
  deliverables: Projected<"Deliverable", FarmDeliverableRecord>[];
  approvals: Projected<"Approval", FarmApprovalRecord>[];
  counts: {
    divisions: number;
    productions: number;
    tasks: number;
    assets: number;
    events: number;
    deliverables: number;
    approvals: number;
    not_promotable: number;
  };
  provenance_policy: {
    classes: readonly string[];
    unknown_is_not_zero: true;
    promotable_requires_human_confirmation: true;
  };
};

function fail(code: Parameters<typeof platformFailure>[0]): IntegrationFailure {
  return platformFailure(code);
}

/** Reads the installation state for every organisation workspace it was given. */
async function readInstallations(
  deps: DiscoveryDependencies,
  token: string,
  workspaces: ArkadiaWorkspaceMembership[]
): Promise<IntegrationResult<Map<string, ArkadiaInstallation | null>>> {
  const installations = new Map<string, ArkadiaInstallation | null>();
  for (const workspace of workspaces) {
    if (workspace.workspace_type !== "ORGANISATION") continue;
    const installation = await deps.client.getInstallation(token, workspace.workspace_id, ARKADIA_PRODUCT_ID);
    if (!installation.ok) return installation;
    installations.set(workspace.workspace_id, installation.data);
  }
  return { ok: true, request_id: null, data: installations };
}

export async function discover(
  deps: DiscoveryDependencies,
  token: string | null,
  options: { requestedWorkspaceId?: string | null } = {}
): Promise<IntegrationResult<IntegrationDiscovery>> {
  if (!token) return fail("PLATFORM_UNAUTHORIZED");

  const identity = await deps.client.getIdentity(token);
  if (!identity.ok) return identity;
  const subject = identity.data;

  // An unverified address is refused before any product lookup: matching an
  // attacker-supplied string against a real account would be an account takeover,
  // not a mapping.
  if (!subject.email_verified || !subject.email) return fail("IDENTITY_UNVERIFIED");

  const record: FarmActorRecord | null = await deps.port.findActorByVerifiedEmail(subject.email);
  const mapped = bindVerifiedSubject(subject, record);
  if (!mapped.ok) return mapped;
  const actor = record as FarmActorRecord;

  const workspaceList = await deps.client.listWorkspaces(token);
  if (!workspaceList.ok) return workspaceList;
  const workspaces = workspaceList.data;

  const organisationWorkspaces = workspaces.filter((entry) => entry.workspace_type === "ORGANISATION");
  if (organisationWorkspaces.length > ARKADIA_MAX_WORKSPACES) {
    // Undecidable inside the bounded fan-out: refusing is the only answer that
    // cannot silently pick a tenant.
    return fail("WORKSPACE_BINDING_AMBIGUOUS");
  }

  const installations = await readInstallations(deps, token, workspaces);
  if (!installations.ok) return installations;

  const binding = resolveWorkspaceBinding({
    workspaces,
    installations: installations.data,
    requestedWorkspaceId: options.requestedWorkspaceId ?? null
  });
  if (!binding.ok) return binding;

  const organisation = await deps.port.readOrganisation(actor.orgId);
  if (!organisation) return fail("ORGANISATION_UNAVAILABLE");

  const limits = deps.limits ?? FARM_DISCOVERY_LIMITS;
  const divisionIds = divisionScopeFor(actor);
  const scope = (limit: number): FarmScope => ({ orgId: actor.orgId, divisionIds, limit });

  const [divisions, productions, tasks, assets, events, deliverables, approvals] = await Promise.all([
    deps.port.readDivisions(scope(limits.divisions)),
    deps.port.readProductions(scope(limits.productions)),
    deps.port.readTasks(scope(limits.tasks)),
    deps.port.readAssets(scope(limits.assets)),
    deps.port.readEvents(scope(limits.events)),
    deps.port.readDeliverables(scope(limits.deliverables)),
    deps.port.readApprovals(scope(limits.approvals))
  ]);

  const projected = {
    productions: productions.map(projectProduction),
    tasks: tasks.map(projectTask),
    assets: assets.map(projectAsset),
    events: events.map(projectEvent),
    deliverables: deliverables.map(projectDeliverable),
    approvals: approvals.map(projectApproval)
  };

  const notPromotable = Object.values(projected)
    .flat()
    .filter((entry) => !entry.provenance.promotable).length;

  return {
    ok: true,
    request_id: identity.request_id,
    data: {
      integration: "arkadia-one",
      product_id: ARKADIA_PRODUCT_ID,
      contract_version: ARKADIA_CONTRACT_VERSION,
      read_only: true,
      request_id: identity.request_id,
      organisation: {
        universal_entity: "Organisation",
        farm_org_id: (organisation as FarmOrganisation).id,
        display_name: (organisation as FarmOrganisation).name,
        workspace_id: binding.data.workspace_id
      },
      identity: mapped.data,
      claim: subject,
      workspace: binding.data,
      divisions: divisions.map(projectDivision),
      ...projected,
      counts: {
        divisions: divisions.length,
        productions: projected.productions.length,
        tasks: projected.tasks.length,
        assets: projected.assets.length,
        events: projected.events.length,
        deliverables: projected.deliverables.length,
        approvals: projected.approvals.length,
        not_promotable: notPromotable
      },
      provenance_policy: {
        classes: PROVENANCE_CLASSES,
        unknown_is_not_zero: true,
        promotable_requires_human_confirmation: true
      }
    }
  };
}
