import { z } from "zod";

export const FACILITY_TYPES = [
  "LAND_PARCEL",
  "ZONE",
  "POND",
  "HUTCHERY",
  "KENNEL",
  "SHED",
  "FEED_MILL",
  "STORE",
  "OFFICE",
  "OTHER"
] as const;

export const FACILITY_STATUSES = ["OPERATIONAL", "UNDER_MAINTENANCE", "DECOMMISSIONED"] as const;
export const MAINTENANCE_KINDS = ["INSPECTION", "REPAIR", "UPGRADE", "CLEANING"] as const;

const optionalText = (max: number) => z.string().trim().max(max).optional();

/**
 * `strict()` is deliberate: an unknown field (for example `verification` or
 * `divisionId`) is a rejected request, not a silently ignored one.
 */
export const facilityInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    facilityType: z.enum(FACILITY_TYPES).optional(),
    status: z.enum(FACILITY_STATUSES).optional(),
    parentId: z.string().min(1).optional(),
    areaHectares: z.coerce.number().positive().max(1000000).optional(),
    nominalCapacity: z.coerce.number().int().positive().max(10000000).optional(),
    capacityUnit: optionalText(20),
    kind: optionalText(40),
    notes: optionalText(500)
  })
  .strict();

export const facilityUpdateInput = facilityInput.partial().extend({
  parentId: z.string().min(1).nullable().optional()
});

export const maintenanceInput = z
  .object({
    kind: z.enum(MAINTENANCE_KINDS),
    performedAt: z.string(),
    summary: z.string().trim().min(3).max(500),
    sourceRef: optionalText(200)
  })
  .strict();

export const maintenanceDecisionInput = z
  .object({
    verification: z.enum(["VERIFIED", "DISPUTED"]),
    evidenceRef: z.string().trim().min(3).max(200)
  })
  .strict();

/**
 * A capacity without a unit is not a measurement, and a unit without a capacity
 * describes nothing. Both are rejected instead of being repaired silently.
 */
export function assertCapacityPair(
  nominalCapacity: number | null | undefined,
  capacityUnit: string | null | undefined
): void {
  const hasCapacity = nominalCapacity !== undefined && nominalCapacity !== null;
  const hasUnit = capacityUnit !== undefined && capacityUnit !== null && capacityUnit.trim() !== "";
  if (hasCapacity && !hasUnit) {
    throw new Error("CAPACITY_UNIT_REQUIRED");
  }
  if (!hasCapacity && hasUnit) {
    throw new Error("CAPACITY_REQUIRED");
  }
}
