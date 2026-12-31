-- Reporting and forecasting (directive domain 13). Additive only: three enums and one new
-- table. Nothing is dropped, retyped or back-filled, so existing rows keep their meaning.
--
-- A forecast is a derived record, not an observation. It stores the daily sample it was
-- computed from (`basis`) and the assumption it makes, so a projected number can be
-- re-derived and challenged instead of being taken on trust.
--
-- `state = 'INSUFFICIENT'` is a first-class outcome: when the basis window does not contain
-- enough observed days, the row keeps the reason and leaves every numeric column NULL. A
-- null projection is "we do not know", which is deliberately not the same value as zero.
--
-- No column here is a confirmed operational measurement. A forecast never feeds a harvest,
-- a mortality balance or a stock level; it is read alongside them.

-- CreateEnum
CREATE TYPE "ForecastMetric" AS ENUM ('MORTALITY', 'HARVEST_YIELD', 'FEED_CONSUMPTION');

-- CreateEnum
CREATE TYPE "ForecastMethod" AS ENUM ('MOVING_AVERAGE', 'LINEAR_TREND');

-- CreateEnum
CREATE TYPE "ForecastState" AS ENUM ('PROJECTED', 'INSUFFICIENT');

-- CreateTable
CREATE TABLE "Forecast" (
    "id" TEXT NOT NULL,
    "divisionId" TEXT NOT NULL,
    "metric" "ForecastMetric" NOT NULL,
    "method" "ForecastMethod" NOT NULL,
    "state" "ForecastState" NOT NULL,
    "basisFrom" TIMESTAMP(3) NOT NULL,
    "basisTo" TIMESTAMP(3) NOT NULL,
    "horizonDays" INTEGER NOT NULL,
    "expectedDays" INTEGER NOT NULL,
    "observedDays" INTEGER NOT NULL,
    "observations" INTEGER NOT NULL,
    "observedTotal" DECIMAL(14,3),
    "projectedTotal" DECIMAL(14,3),
    "lowerBound" DECIMAL(14,3),
    "upperBound" DECIMAL(14,3),
    "unit" TEXT,
    "basis" JSONB,
    "assumption" TEXT,
    "gap" TEXT,
    "generatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Forecast_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Forecast_divisionId_metric_createdAt_idx" ON "Forecast"("divisionId", "metric", "createdAt");

-- CreateIndex
CREATE INDEX "Forecast_state_idx" ON "Forecast"("state");

-- AddForeignKey
ALTER TABLE "Forecast" ADD CONSTRAINT "Forecast_divisionId_fkey" FOREIGN KEY ("divisionId") REFERENCES "Division"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Forecast" ADD CONSTRAINT "Forecast_generatedById_fkey" FOREIGN KEY ("generatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
