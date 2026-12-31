# Farm OS — Domain 13: Reporting and forecasting

Directive requirement: *"Reporting and forecasting"* (Deliverable 3, item 13).

## State before this slice

`PARTIAL`, with the recorded gap **"Daily reports and summaries only; no forecast path at all"**.
`DailyReport` and `summary` existed; there was no `Forecast` model, no forecast route and no
forecast test. The gap was accurate.

## State after this slice

`PRESENT`, measured by `tests/acceptance/domain-contract.ts` from the schema, the route tree and
the test tree rather than from this document.

| Evidence | Location |
| --- | --- |
| Model | `prisma/schema.prisma` → `Forecast` (+ `ForecastMetric`, `ForecastMethod`, `ForecastState`) |
| Migration | `prisma/migrations/20270103120000_farm_forecasts/migration.sql` — additive only |
| Pure rules | `src/lib/forecast-rules.ts` |
| Service | `src/lib/services/forecasting.ts` |
| Routes | `GET|POST /api/forecasts`, `GET /api/forecasts/[id]` |
| Unit proofs | `tests/unit/forecast-rules.test.ts` |
| Database proofs | `tests/atomicity/forecasts.test.ts` |

## The three decisions that make this a forecast rather than a guess

### 1. A day nobody reported on is not a day of zero

The sample is built from **observed days** — days on which the division filed a daily report —
not from the calendar. A calendar day with no report is a day nobody looked, so it is absent from
the sample rather than filled with `0`. This is the same rule the register states elsewhere as
*unknown is not zero*, applied to time instead of to a quantity.

The window's coverage is therefore part of the result (`observedDays / expectedDays`, stored and
returned), not an assumption buried in a mean.

### 2. A basis that cannot support a projection produces no number

`assessBasis` refuses to project when fewer than `MIN_OBSERVATIONS` (7) days were observed, or when
coverage is below `MIN_COVERAGE` (50%). The refusal is **recorded**, not thrown away: the row is
persisted with `state = 'INSUFFICIENT'`, every numeric column `NULL`, and `gap` naming the exact
shortfall ("Only 3 of 28 days in the basis window were observed…"). A null projection is
distinguishable from a projection of zero, in the database and in the API.

### 3. A forecast is derived, and never becomes an operational record

The row stores the daily sample it was computed from (`basis.days`), the fitted daily values, the
residual spread and a plain-language `assumption`. A reader can re-derive the number and challenge
it. Generating a forecast writes **no** harvest, report, stock movement or balance — proven by a
test that counts those tables around a generation.

## Metric sources and what is deliberately excluded

| Metric | Source | Excluded, and why |
| --- | --- | --- |
| `MORTALITY` | `MortalityRecord` via cohort → cycle → unit | nothing — the record is the count |
| `HARVEST_YIELD` | `HarvestRecord` | rows with `quantityStatus = UNKNOWN` or a null quantity: an unweighed harvest is not a harvest of nothing. Counted in `basis.excluded.unquantified` |
| `FEED_CONSUMPTION` | `AquacultureFeedingEvent` | `status = NOT_FED` rows: the quantity on those rows is what was withheld, not what was consumed. Counted in `basis.excluded.notFed` |

## Bounds

Bounds are the projection ± one standard deviation of the daily residual, widened by `√horizon`
and clamped at zero. They are a spread of the observed variation. The stored `assumption` says so
explicitly and states that they are **not** a confidence interval, because claiming an interval
would require a distributional assumption this product has not earned.

## What is still open

- Three metrics only. Feed conversion, mortality *rate* against a live head count, and price
  forecasting are not implemented.
- No forecast-versus-actual reconciliation: a projection is not yet scored against what happened,
  so the product cannot say whether its own forecasts are any good.
- `LINEAR_TREND` is unweighted least squares with no seasonality term. On a farm, seasonality is
  the obvious next term and its absence is a known limitation rather than an oversight.
- No UI surface reads the forecast route yet.

## Provenance statement

This document describes a capability that exists and is measured by an executable contract. It is
not an acceptance: no authorised identity has exercised the workflow against representative
production data (G7), the route has not been deployed (G6 deployed leg), and the programme
contracts CONTRACT-01/CONTRACT-02 remain unratified (G9). Domain `PRESENT` means the evidence
resolves, not that the capability is accepted.
