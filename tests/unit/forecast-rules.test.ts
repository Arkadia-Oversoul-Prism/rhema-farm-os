import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MIN_COVERAGE,
  MIN_OBSERVATIONS,
  assessBasis,
  describeAssumption,
  dominantUnit,
  project,
  type SamplePoint
} from "../../src/lib/forecast-rules";

const series = (values: number[], start = "2027-01-01"): SamplePoint[] => {
  const origin = Date.parse(`${start}T00:00:00.000Z`);
  return values.map((value, index) => ({
    date: new Date(origin + index * 86_400_000).toISOString().slice(0, 10),
    value
  }));
};

const close = (actual: number, expected: number, tolerance = 0.01) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ~${expected}, received ${actual}`);

test("a basis with too few observed days produces no projection at all", () => {
  const verdict = assessBasis(MIN_OBSERVATIONS - 1, 28);
  assert.equal(verdict.usable, false);
  assert.match(verdict.reason ?? "", /required before a projection is attempted/);
});

test("a basis with enough days but too little coverage produces no projection", () => {
  const verdict = assessBasis(MIN_OBSERVATIONS, Math.ceil(MIN_OBSERVATIONS / MIN_COVERAGE) + 1);
  assert.equal(verdict.usable, false);
  assert.match(verdict.reason ?? "", /is required/);
});

test("a basis window with no days at all is undecidable rather than empty", () => {
  const verdict = assessBasis(0, 0);
  assert.equal(verdict.usable, false);
  assert.equal(verdict.coverage, 0);
  assert.match(verdict.reason ?? "", /nothing was observed/);
});

test("a sufficient basis is usable and reports its coverage", () => {
  const verdict = assessBasis(20, 28);
  assert.equal(verdict.usable, true);
  assert.equal(verdict.reason, null);
  close(verdict.coverage, 20 / 28, 0.0001);
});

test("the moving average projects the observed daily mean across the horizon", () => {
  const projection = project(series([1, 2, 3, 4, 5, 6, 7]), 7, "MOVING_AVERAGE");
  assert.equal(projection.observations, 7);
  close(projection.observedTotal, 28);
  close(projection.projectedTotal, 28);
  close(projection.residualStdDev, 2);
  close(projection.lowerBound, 28 - 2 * Math.sqrt(7));
  close(projection.upperBound, 28 + 2 * Math.sqrt(7));
});

test("a flat sample has zero residual spread, so its bounds are the projection itself", () => {
  const projection = project(series([5, 5, 5, 5, 5, 5, 5]), 7, "MOVING_AVERAGE");
  close(projection.projectedTotal, 35);
  close(projection.lowerBound, 35);
  close(projection.upperBound, 35);
});

test("a perfect trend line projects exactly, with no invented spread", () => {
  const projection = project(series([1, 2, 3, 4, 5, 6, 7]), 7, "LINEAR_TREND");
  // values 1..7 over indices 0..6 fit value = 1 + index, so days 7..13 project 8..14.
  close(projection.projectedTotal, 77);
  close(projection.residualStdDev, 0);
  close(projection.lowerBound, 77);
  close(projection.upperBound, 77);
});

test("a declining trend never projects a negative quantity", () => {
  const projection = project(series([10, 8, 6, 4, 2, 0, 0]), 3, "LINEAR_TREND");
  assert.equal(projection.projectedTotal, 0, "a negative projection must clamp at zero");
  assert.ok(projection.lowerBound >= 0);
  assert.ok(projection.upperBound >= 0);
});

test("a horizon shorter than the trend's decay still yields the fitted daily values", () => {
  const projection = project(series([1, 2, 3, 4, 5, 6, 7]), 3, "LINEAR_TREND");
  assert.deepEqual(projection.fitted, [8, 9, 10]);
});

test("projection rejects a horizon that is not a whole positive number of days", () => {
  assert.throws(() => project(series([1, 2, 3]), 0, "MOVING_AVERAGE"), RangeError);
  assert.throws(() => project(series([1, 2, 3]), 1.5, "MOVING_AVERAGE"), RangeError);
});

test("projection refuses an empty sample instead of returning zero", () => {
  assert.throws(() => project([], 7, "MOVING_AVERAGE"), RangeError);
});

test("mixed or absent units are reported as unknown rather than as the first unit seen", () => {
  assert.equal(dominantUnit(["kg", "kg"]), "kg");
  assert.equal(dominantUnit(["kg", "crate"]), null);
  assert.equal(dominantUnit([null, undefined]), null);
  assert.equal(dominantUnit(["kg", null]), "kg");
});

test("the assumption text states the method, the horizon and that the bounds are not an interval", () => {
  const text = describeAssumption("MOVING_AVERAGE", 7, 20, "kg");
  assert.match(text, /mean of the observed daily totals held flat/);
  assert.match(text, /7 day\(s\) from 20 observed day\(s\)/);
  assert.match(text, /not a confidence interval/);
  assert.match(text, /Values are in kg/);
  assert.match(describeAssumption("LINEAR_TREND", 3, 10, null), /no unit is claimed/);
});
