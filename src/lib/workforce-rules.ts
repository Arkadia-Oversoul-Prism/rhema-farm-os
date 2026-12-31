/**
 * The honesty rules for workforce records, kept pure so they can be exercised without a database.
 *
 * Two distinctions decide whether a roster is trustworthy, and both are computed here rather than
 * left to a caller: an invitation is not cover, and a claim of competence is not competence.
 */

export type AssignmentLike = { status: string };

/** The only states in which a rostered person is actually expected to be present. */
const COVER_STATES = new Set(["CONFIRMED", "COMPLETED"]);

export type CoverageState = "UNKNOWN" | "UNFILLED" | "PARTIAL" | "FILLED" | "OVERSTAFFED";

export type Coverage = {
  state: CoverageState;
  /** Null when the requirement was never established. It is not zero. */
  required: number | null;
  confirmed: number;
  /** How many more people are needed, or null when the shortfall is unknown. */
  shortfall: number | null;
  note: string;
};

export function coverCount(assignments: readonly AssignmentLike[]): number {
  return assignments.filter((assignment) => COVER_STATES.has(assignment.status)).length;
}

/**
 * A shift whose required headcount was never recorded has *unknown* cover, not full cover: no
 * number of confirmed assignments can satisfy a requirement nobody stated. Reporting it as FILLED
 * would invent the requirement, and reporting it as UNFILLED would invent a shortfall.
 */
export function assessCoverage(
  requiredHeadcount: number | null | undefined,
  assignments: readonly AssignmentLike[]
): Coverage {
  const confirmed = coverCount(assignments);
  if (requiredHeadcount === null || requiredHeadcount === undefined) {
    return {
      state: "UNKNOWN",
      required: null,
      confirmed,
      shortfall: null,
      note: "No required headcount was recorded, so cover cannot be judged."
    };
  }
  if (requiredHeadcount === 0) {
    return {
      state: "FILLED",
      required: 0,
      confirmed,
      shortfall: 0,
      note: "The shift requires nobody."
    };
  }
  const shortfall = requiredHeadcount - confirmed;
  const state: CoverageState =
    confirmed === 0 ? "UNFILLED" : shortfall > 0 ? "PARTIAL" : shortfall === 0 ? "FILLED" : "OVERSTAFFED";
  return {
    state,
    required: requiredHeadcount,
    confirmed,
    shortfall: shortfall > 0 ? shortfall : 0,
    note:
      state === "OVERSTAFFED"
        ? `Rostered ${confirmed} for ${requiredHeadcount} places.`
        : state === "FILLED"
          ? `Rostered ${confirmed} for ${requiredHeadcount} places.`
          : `Rostered ${confirmed} of ${requiredHeadcount}; ${shortfall} still needed.`
  };
}

export type EffectiveCompetencyState = "CLAIMED" | "ASSESSED" | "EXPIRED" | "REVOKED";

export type HoldingLike = { state: string; expiresAt?: Date | string | null };

/**
 * A lapse is decided when the record is read, not when it was written: an assessment that expired
 * yesterday is still stored as ASSESSED, and must not be read as current competence.
 */
export function effectiveCompetencyState(
  holding: HoldingLike | null | undefined,
  now: Date = new Date()
): EffectiveCompetencyState | "NONE" {
  if (!holding) return "NONE";
  if (holding.state === "REVOKED") return "REVOKED";
  if (holding.state !== "ASSESSED") return "CLAIMED";
  if (holding.expiresAt) {
    const expiry = holding.expiresAt instanceof Date ? holding.expiresAt : new Date(holding.expiresAt);
    if (!Number.isNaN(expiry.getTime()) && expiry.getTime() <= now.getTime()) return "EXPIRED";
  }
  return "ASSESSED";
}

export type CompetencyVerdict = "NO_REQUIREMENT" | "VERIFIED" | "VERIFIED_WITH_GAPS" | "INCOMPLETE";

export type RequirementLike = { competencyId: string; name: string; mandatory: boolean };

export type CompetencyAssessment = {
  verdict: CompetencyVerdict;
  /** Mandatory competencies the person does not hold as a live assessment. */
  missing: { competencyId: string; name: string }[];
  /** Non-mandatory competencies that are also missing. A gap, never a refusal. */
  gaps: { competencyId: string; name: string }[];
};

/**
 * Grades a person against a shift's declared competencies. A shift that declares none is
 * `NO_REQUIREMENT` rather than `VERIFIED`, because "nothing was asked for" is not "everything was
 * proven" — and a claim (CLAIMED) or a lapsed assessment (EXPIRED) never satisfies a requirement.
 */
export function assessCompetencies(
  requirements: readonly RequirementLike[],
  holdings: ReadonlyMap<string, HoldingLike> | Record<string, HoldingLike>,
  now: Date = new Date()
): CompetencyAssessment {
  const record = holdings as Record<string, HoldingLike>;
  const lookup = (competencyId: string): HoldingLike | undefined =>
    holdings instanceof Map ? holdings.get(competencyId) : record[competencyId];

  if (requirements.length === 0) return { verdict: "NO_REQUIREMENT", missing: [], gaps: [] };

  const missing: { competencyId: string; name: string }[] = [];
  const gaps: { competencyId: string; name: string }[] = [];
  for (const requirement of requirements) {
    if (effectiveCompetencyState(lookup(requirement.competencyId), now) === "ASSESSED") continue;
    const entry = { competencyId: requirement.competencyId, name: requirement.name };
    (requirement.mandatory ? missing : gaps).push(entry);
  }

  const verdict: CompetencyVerdict =
    missing.length > 0 ? "INCOMPLETE" : gaps.length > 0 ? "VERIFIED_WITH_GAPS" : "VERIFIED";
  return { verdict, missing, gaps };
}

/**
 * A responsibility records accountability and grants nothing. This predicate exists so a caller
 * cannot accidentally route authority through it: the answer is always false, whatever is stored.
 */
export function responsibilityGrantsAuthority(): false {
  return false;
}
