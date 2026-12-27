/**
 * The read-only port the Arkadia discovery surface consumes.
 *
 * Farm OS owns these records. The adapter reads them through this interface and
 * never writes: there is no method here that mutates state, and the Prisma
 * implementation (`repository.ts`) issues only `findMany`/`findUnique`.
 *
 * Types are deliberately plain (strings and numbers, not Prisma enums) so the
 * projection rules in `mapping.ts` are testable without a database and so a
 * schema addition cannot silently widen what the adapter exposes.
 */

export type FarmRoleName = "ADMIN" | "EXECUTIVE" | "OPERATIONS_MANAGER" | "MARKETING";

export type FarmDivisionGrant = {
  divisionId: string;
  level: "READ" | "WRITE" | "MANAGE";
};

export type FarmActorRecord = {
  id: string;
  orgId: string;
  name: string;
  email: string;
  role: FarmRoleName;
  isActive: boolean;
  canAccessRecipes: boolean;
  canAccessFinance: boolean;
  divisionAccess: FarmDivisionGrant[];
};

export type FarmOrganisation = {
  id: string;
  name: string;
};

export type FarmDivision = {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
};

export type FarmScope = {
  orgId: string;
  /** `null` means "every division in the organisation"; `[]` means "none". */
  divisionIds: string[] | null;
  limit: number;
};

export type FarmProductionKind = "FEED_BATCH" | "AQUACULTURE_HOLDING" | "LITTER";

export type FarmProductionRecord = {
  kind: FarmProductionKind;
  id: string;
  label: string;
  divisionId: string | null;
  status: string;
  recordedAt: string;
  startedAt: string | null;
  /** Never a coerced zero: an unknown quantity is `null` and carries `quantityStatus`. */
  quantity: number | null;
  quantityUnit: string | null;
  quantityStatus: "ESTIMATED" | "CONFIRMED" | "UNKNOWN" | null;
  /** Verification evidence the record itself carries, if any. */
  verification: string | null;
  /** Explicit provenance class declared by the source record, if any. */
  sourceClass: string | null;
  /** True when the record originated from a historical reconstruction. */
  reconstructed: boolean;
  /** True when the record has attached photographic evidence. */
  hasPhotographicEvidence: boolean;
};

export type FarmTaskRecord = {
  id: string;
  divisionId: string;
  title: string;
  status: string;
  assignedToId: string | null;
  dueAt: string | null;
  createdAt: string;
};

export type FarmAssetRecord = {
  id: string;
  name: string;
  category: string;
  divisionId: string | null;
  ownerType: string;
  verificationStatus: string;
  identifier: string | null;
  createdAt: string;
};

export type FarmEventRecord = {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  divisionId: string | null;
  createdAt: string;
};

export type FarmDeliverableRecord = {
  id: string;
  divisionId: string;
  reportDate: string;
  status: string;
  authorId: string;
};

/**
 * A human decision the product has recorded but not yet made. Reported as
 * `Approval` so the platform can see pending human authority without being able
 * to enact it.
 */
export type FarmApprovalRecord = {
  id: string;
  kind: "ASSET_VERIFICATION" | "SNAPSHOT_VERIFICATION" | "RECONSTRUCTION_CONFIRMATION";
  subjectId: string;
  divisionId: string | null;
  recordedAt: string;
};

export interface FarmReadPort {
  findActorByVerifiedEmail(email: string): Promise<FarmActorRecord | null>;
  findActorById(id: string): Promise<FarmActorRecord | null>;
  readOrganisation(orgId: string): Promise<FarmOrganisation | null>;
  readDivisions(scope: FarmScope): Promise<FarmDivision[]>;
  readProductions(scope: FarmScope): Promise<FarmProductionRecord[]>;
  readTasks(scope: FarmScope): Promise<FarmTaskRecord[]>;
  readAssets(scope: FarmScope): Promise<FarmAssetRecord[]>;
  readEvents(scope: FarmScope): Promise<FarmEventRecord[]>;
  readDeliverables(scope: FarmScope): Promise<FarmDeliverableRecord[]>;
  readApprovals(scope: FarmScope): Promise<FarmApprovalRecord[]>;
}
