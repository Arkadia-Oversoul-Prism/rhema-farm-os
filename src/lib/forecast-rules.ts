/**
 * The pure rules behind a forecast: no database, no clock, no request.
 *
 * Two properties matter more than the arithmetic.
 *
 * 1. A sample that is too small or too sparse produces **no number at all**. A projection
 *    computed from three days is indistinguishable from a guess, so it is reported as
 *    `INSUFFICIENT` with the reason, never as a small number.
 * 2. The rate is expressed **per observed day**. A calendar day nobody reported on is not a
 *    day of zero production — it is a day that was never observed — so the coverage of the
 *    window is part of the result rather than an assumption hidden inside a mean.
 */

export type ForecastMethod = "MOVING_AVERAGE" | "LINEAR_TREND";

/** A day is only usable as a sample point if a human actually observed it. */
export type SamplePoint = { date: string; value: number };

export const DAY_MS = 86_400_000;

/** Below this many observed days, no projection is attempted. */
export const MIN_OBSERVATIONS = 7;

/** Below this share of the window observed, no projection is attempted. */
export const MIN_COVERAGE = 0.5;

export type BasisVerdict = {
  usable: boolean;
  coverage: number;
  /** Present only when the basis cannot support a projection. */
  reason: string | null;
};

export function assessBasis(observedDays: number, expectedDays: number): BasisVerdict {
  if (!Number.isFinite(observedDays) || !Number.isFinite(expectedDays) || expectedDays <= 0) {
    return { usable: false, coverage: 0, reason: "The basis window contains no days, so nothing was observed." };
  }
  const coverage = observedDays / expectedDays;
  if (observedDays < MIN_OBSERVATIONS) {
    return {
      usable: false,
      coverage,
      reason:
        `Only ${observedDays} of ${expectedDays} days in the basis window were observed, ` +
        `and ${MIN_OBSERVATIONS} are required before a projection is attempted.`
    };
  }
  if (coverage < MIN_COVERAGE) {
    return {
      usable: false,
      coverage,
      reason:
        `Only ${Math.round(coverage * 100)}% of the basis window was observed ` +
        `(${observedDays} of ${expectedDays} days) and ${Math.round(MIN_COVERAGE * 100)}% is required.`
    };
  }
  return { usable: true, coverage, reason: null };
}

export type Projection = {
  observations: number;
  observedTotal: number;
  projectedTotal: number;
  lowerBound: number;
  upperBound: number;
  /** Standard deviation of the daily residual. Not a confidence interval. */
  residualStdDev: number;
  /** The fitted value for each projected day, so the total can be re-derived. */
  fitted: number[];
};

const round = (value: number) => Number(value.toFixed(3));

function dayOffset(from: string, to: string): number {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
}

/**
 * Projects a daily sample over `horizonDays`.
 *
 * Bounds are one standard deviation of the daily residual widened across the horizon, clamped
 * at zero. They are a spread of the observed variation, not a confidence interval, and the
 * assumption text stored beside a forecast says so.
 */
export function project(points: SamplePoint[], horizonDays: number, method: ForecastMethod): Projection {
  if (!Number.isInteger(horizonDays) || horizonDays < 1) {
    throw new RangeError("The horizon must be a whole number of days greater than zero.");
  }
  if (points.length === 0) {
    throw new RangeError("A projection needs at least one observed day.");
  }

  const ordered = [...points].sort((a, b) => a.date.localeCompare(b.date));
  const origin = ordered[0].date;
  const indices = ordered.map((point) => dayOffset(origin, point.date));
  const values = ordered.map((point) => point.value);
  const observedTotal = values.reduce((total, value) => total + value, 0);
  const mean = observedTotal / values.length;

  let slope = 0;
  let intercept = mean;
  if (method === "LINEAR_TREND") {
    const meanIndex = indices.reduce((total, index) => total + index, 0) / indices.length;
    const denominator = indices.reduce((total, index) => total + (index - meanIndex) ** 2, 0);
    if (denominator > 0) {
      const numerator = indices.reduce(
        (total, index, position) => total + (index - meanIndex) * (values[position] - mean),
        0
      );
      slope = numerator / denominator;
      intercept = mean - slope * meanIndex;
    }
  }

  const fittedAt = (index: number) => Math.max(0, intercept + slope * index);
  const fitted = Array.from({ length: horizonDays }, (_, step) => fittedAt(Math.max(...indices) + step + 1));
  const projectedTotal = fitted.reduce((total, value) => total + value, 0);

  const residuals = values.map((value, position) => value - fittedAt(indices[position]));
  const residualStdDev = Math.sqrt(residuals.reduce((total, residual) => total + residual ** 2, 0) / residuals.length);
  const spread = residualStdDev * Math.sqrt(horizonDays);

  return {
    observations: values.length,
    observedTotal: round(observedTotal),
    projectedTotal: round(projectedTotal),
    lowerBound: round(Math.max(0, projectedTotal - spread)),
    upperBound: round(projectedTotal + spread),
    residualStdDev: round(residualStdDev),
    fitted: fitted.map(round)
  };
}

/**
 * The unit a basis actually supports. Mixed or absent units yield `null` rather than the first
 * unit seen, because a total summed across two units is not a quantity of either.
 */
export function dominantUnit(units: (string | null | undefined)[]): string | null {
  const present = new Set(units.filter((unit): unit is string => Boolean(unit)));
  return present.size === 1 ? [...present][0] : null;
}

export function describeAssumption(
  method: ForecastMethod,
  horizonDays: number,
  observedDays: number,
  unit: string | null
): string {
  const shape =
    method === "LINEAR_TREND"
      ? "a least-squares straight line through the observed daily totals"
      : "the mean of the observed daily totals held flat";
  const unitNote = unit ? ` Values are in ${unit}.` : " The basis has no single unit, so no unit is claimed.";
  return (
    `Projects ${shape} across ${horizonDays} day(s) from ${observedDays} observed day(s), ` +
    `assuming the reporting cadence and operating conditions of the basis window continue. ` +
    `The bounds are one standard deviation of the daily variation, not a confidence interval.${unitNote}`
  );
}
