import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { withAudit } from "../audit";
import { assertDivisionAccess, divisionScope, visibleDivisionIds } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { startOfDay, endOfDay, toNumber } from "./common";
import {
  DAY_MS,
  assessBasis,
  describeAssumption,
  dominantUnit,
  project,
  type ForecastMethod,
  type SamplePoint
} from "../forecast-rules";

export const forecastInput = z.object({
  divisionId: z.string().min(1),
  metric: z.enum(["MORTALITY", "HARVEST_YIELD", "FEED_CONSUMPTION"]),
  method: z.enum(["MOVING_AVERAGE", "LINEAR_TREND"]).default("MOVING_AVERAGE"),
  basisDays: z.coerce.number().int().min(7).max(180).default(28),
  horizonDays: z.coerce.number().int().min(1).max(90).default(7)
});

const dayKey = (date: Date) => date.toISOString().slice(0, 10);

type MetricSample = {
  /** Daily totals keyed by calendar day, summed from rows that actually carry a quantity. */
  totals: Map<string, number>;
  units: (string | null)[];
  fixedUnit: string | null;
  /** Source rows deliberately left out because their quantity was never established. */
  excluded: { unquantified: number; notFed: number };
};

/**
 * Reads the metric's source rows for the window. A row whose quantity is unknown is counted
 * in `excluded` rather than added as zero: a harvest nobody weighed is not a harvest of
 * nothing, and a feed day recorded as not fed is not a day of zero consumption.
 */
async function sampleMetric(
  metric: "MORTALITY" | "HARVEST_YIELD" | "FEED_CONSUMPTION",
  divisionId: string,
  from: Date,
  to: Date
): Promise<MetricSample> {
  const sample: MetricSample = {
    totals: new Map(),
    units: [],
    fixedUnit: null,
    excluded: { unquantified: 0, notFed: 0 }
  };
  const add = (date: Date, value: number) => {
    const key = dayKey(date);
    sample.totals.set(key, (sample.totals.get(key) ?? 0) + value);
  };

  if (metric === "MORTALITY") {
    sample.fixedUnit = "head";
    const rows = await prisma.mortalityRecord.findMany({
      where: { cohort: { cycle: { unit: { divisionId } } }, occurredAt: { gte: from, lte: to } },
      select: { quantity: true, occurredAt: true }
    });
    for (const row of rows) add(row.occurredAt, row.quantity);
    return sample;
  }

  if (metric === "HARVEST_YIELD") {
    const rows = await prisma.harvestRecord.findMany({
      where: { divisionId, harvestedAt: { gte: from, lte: to } },
      select: { quantity: true, quantityUnit: true, quantityStatus: true, harvestedAt: true }
    });
    for (const row of rows) {
      if (row.quantity === null || row.quantityStatus === "UNKNOWN") {
        sample.excluded.unquantified += 1;
        continue;
      }
      add(row.harvestedAt, toNumber(row.quantity));
      sample.units.push(row.quantityUnit);
    }
    return sample;
  }

  const rows = await prisma.aquacultureFeedingEvent.findMany({
    where: { unit: { divisionId }, fedAt: { gte: from, lte: to } },
    select: { quantity: true, quantityUnit: true, status: true, fedAt: true }
  });
  for (const row of rows) {
    if (row.status === "NOT_FED") {
      // The quantity on a not-fed row is what was withheld, not what was consumed.
      sample.excluded.notFed += 1;
      continue;
    }
    add(row.fedAt, toNumber(row.quantity));
    sample.units.push(row.quantityUnit);
  }
  return sample;
}

/**
 * The observed days of a division: the days on which somebody filed a daily report. A day
 * with no report is not a day of zero activity, it is a day nobody looked, so it is excluded
 * from the sample instead of being filled with zero.
 */
async function observedDays(divisionId: string, from: Date, to: Date): Promise<string[]> {
  const reports = await prisma.dailyReport.findMany({
    where: { divisionId, reportDate: { gte: from, lte: to } },
    select: { reportDate: true }
  });
  return [...new Set(reports.map((report) => dayKey(report.reportDate)))].sort();
}

export async function generateForecast(actor: Actor, input: unknown) {
  if (!hasCapability(actor, "ops:write")) {
    throw new ApiError(403, "You are not allowed to generate forecasts.");
  }
  const data = forecastInput.parse(input);
  await assertDivisionAccess(actor, data.divisionId, "WRITE");

  const today = new Date();
  const basisTo = endOfDay(today);
  const basisFrom = startOfDay(new Date(today.getTime() - (data.basisDays - 1) * DAY_MS));
  const expectedDays = data.basisDays;

  const [observed, sample] = await Promise.all([
    observedDays(data.divisionId, basisFrom, basisTo),
    sampleMetric(data.metric, data.divisionId, basisFrom, basisTo)
  ]);

  const points: SamplePoint[] = observed.map((date) => ({ date, value: sample.totals.get(date) ?? 0 }));
  const verdict = assessBasis(points.length, expectedDays);
  const unit = sample.fixedUnit ?? dominantUnit(sample.units);
  const basis = {
    days: points,
    coverage: Number(verdict.coverage.toFixed(4)),
    excluded: sample.excluded
  };

  const common = {
    divisionId: data.divisionId,
    metric: data.metric,
    method: data.method as ForecastMethod,
    basisFrom,
    basisTo,
    horizonDays: data.horizonDays,
    expectedDays,
    observedDays: points.length,
    observations: points.length,
    generatedById: actor.id
  };

  const record = verdict.usable
    ? (() => {
        const projection = project(points, data.horizonDays, data.method as ForecastMethod);
        return {
          ...common,
          state: "PROJECTED" as const,
          observedTotal: projection.observedTotal,
          projectedTotal: projection.projectedTotal,
          lowerBound: projection.lowerBound,
          upperBound: projection.upperBound,
          unit,
          basis: { ...basis, fitted: projection.fitted, residualStdDev: projection.residualStdDev },
          assumption: describeAssumption(data.method as ForecastMethod, data.horizonDays, points.length, unit),
          gap: null
        };
      })()
    : {
        ...common,
        state: "INSUFFICIENT" as const,
        observedTotal: null,
        projectedTotal: null,
        lowerBound: null,
        upperBound: null,
        unit,
        basis,
        assumption: null,
        gap: verdict.reason
      };

  const created = await withAudit(
    (tx) => tx.forecast.create({ data: record }),
    (forecast) => ({
      actorId: actor.id,
      action: "forecast.generate",
      entityType: "Forecast",
      entityId: forecast.id,
      divisionId: data.divisionId,
      context: {
        metric: data.metric,
        method: data.method,
        state: forecast.state,
        horizonDays: data.horizonDays,
        observedDays: points.length,
        expectedDays
      }
    })
  );
  return present(created);
}

function present(forecast: {
  id: string;
  divisionId: string;
  metric: string;
  method: string;
  state: string;
  basisFrom: Date;
  basisTo: Date;
  horizonDays: number;
  expectedDays: number;
  observedDays: number;
  observations: number;
  observedTotal: unknown;
  projectedTotal: unknown;
  lowerBound: unknown;
  upperBound: unknown;
  unit: string | null;
  basis: unknown;
  assumption: string | null;
  gap: string | null;
  generatedById: string | null;
  createdAt: Date;
}) {
  const projected = forecast.state === "PROJECTED";
  return {
    id: forecast.id,
    divisionId: forecast.divisionId,
    metric: forecast.metric,
    method: forecast.method,
    state: forecast.state,
    basisFrom: forecast.basisFrom,
    basisTo: forecast.basisTo,
    horizonDays: forecast.horizonDays,
    expectedDays: forecast.expectedDays,
    observedDays: forecast.observedDays,
    observations: forecast.observations,
    coverage: Number((forecast.observedDays / forecast.expectedDays).toFixed(4)),
    unit: forecast.unit,
    // A projection that could not be made reports nulls, never zeros.
    observedTotal: projected ? toNumber(forecast.observedTotal as never) : null,
    projectedTotal: projected ? toNumber(forecast.projectedTotal as never) : null,
    lowerBound: projected ? toNumber(forecast.lowerBound as never) : null,
    upperBound: projected ? toNumber(forecast.upperBound as never) : null,
    basis: forecast.basis,
    assumption: forecast.assumption,
    gap: forecast.gap,
    generatedById: forecast.generatedById,
    createdAt: forecast.createdAt
  };
}

export async function listForecasts(
  actor: Actor,
  filters: { divisionId?: string; metric?: string; limit?: string }
) {
  if (!hasCapability(actor, "ops:read")) {
    throw new ApiError(403, "You are not allowed to view forecasts.");
  }
  if (filters.divisionId) await assertDivisionAccess(actor, filters.divisionId, "READ");
  const ids = await visibleDivisionIds(actor);
  const limit = Math.min(Math.max(Number(filters.limit ?? 20) || 20, 1), 100);

  const rows = await prisma.forecast.findMany({
    where: {
      ...(filters.divisionId ? { divisionId: filters.divisionId } : divisionScope(ids)),
      ...(filters.metric ? { metric: filters.metric as never } : {})
    },
    orderBy: { createdAt: "desc" },
    take: limit
  });
  return rows.map(present);
}

export async function readForecast(actor: Actor, id: string) {
  if (!hasCapability(actor, "ops:read")) {
    throw new ApiError(403, "You are not allowed to view forecasts.");
  }
  const forecast = await prisma.forecast.findUnique({ where: { id } });
  if (!forecast) throw new ApiError(404, "Forecast not found.");
  await assertDivisionAccess(actor, forecast.divisionId, "READ");
  return present(forecast);
}
