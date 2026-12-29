/**
 * Extent and capacity arithmetic for the land and facility register.
 *
 * Two rules are load-bearing here and are the reason this is not a plain sum:
 * an unrecorded extent is unknown, not zero, and capacities expressed in
 * different units are not comparable. Both are counted, never coerced.
 */

export type FacilityExtentRow = {
  facilityType: string | null;
  status: string;
  areaHectares: number | null;
  nominalCapacity: number | null;
  capacityUnit: string | null;
};

export type FacilityExtentSummary = {
  facilities: number;
  landParcels: number;
  operational: number;
  underMaintenance: number;
  decommissioned: number;
  areaKnownHectares: number;
  areaUnknownCount: number;
  capacityKnownCount: number;
  capacityUnknownCount: number;
  /** Declared capacity per unit. Values in different units are never added together. */
  capacityByUnit: Record<string, number>;
};

const round = (value: number, places: number): number => Number(value.toFixed(places));

export function summariseFacilityExtent(rows: FacilityExtentRow[]): FacilityExtentSummary {
  const summary: FacilityExtentSummary = {
    facilities: rows.length,
    landParcels: 0,
    operational: 0,
    underMaintenance: 0,
    decommissioned: 0,
    areaKnownHectares: 0,
    areaUnknownCount: 0,
    capacityKnownCount: 0,
    capacityUnknownCount: 0,
    capacityByUnit: {}
  };

  for (const row of rows) {
    if (row.facilityType === "LAND_PARCEL") summary.landParcels += 1;
    if (row.status === "OPERATIONAL") summary.operational += 1;
    if (row.status === "UNDER_MAINTENANCE") summary.underMaintenance += 1;
    if (row.status === "DECOMMISSIONED") summary.decommissioned += 1;

    if (row.areaHectares === null) {
      summary.areaUnknownCount += 1;
    } else {
      summary.areaKnownHectares += row.areaHectares;
    }

    if (row.nominalCapacity === null) {
      summary.capacityUnknownCount += 1;
    } else {
      const unit = (row.capacityUnit ?? "").trim();
      if (unit === "") {
        // A capacity without a unit is not a measurement; count it as unknown
        // rather than inventing a unit that would make it aggregatable.
        summary.capacityUnknownCount += 1;
        continue;
      }
      summary.capacityKnownCount += 1;
      summary.capacityByUnit[unit] = (summary.capacityByUnit[unit] ?? 0) + row.nominalCapacity;
    }
  }

  summary.areaKnownHectares = round(summary.areaKnownHectares, 4);
  for (const [unit, total] of Object.entries(summary.capacityByUnit)) {
    summary.capacityByUnit[unit] = round(total, 3);
  }

  return summary;
}

/**
 * Renders a declared extent for display without turning "not recorded" into a
 * number. Callers get an explicit label so a missing measurement stays visible.
 */
export function describeExtent(areaHectares: number | null): string {
  return areaHectares === null ? "not recorded" : `${areaHectares} ha`;
}

export function describeCapacity(nominalCapacity: number | null, unit: string | null): string {
  if (nominalCapacity === null) return "not recorded";
  const trimmed = (unit ?? "").trim();
  return trimmed === "" ? `${nominalCapacity} (unit not recorded)` : `${nominalCapacity} ${trimmed}`;
}
