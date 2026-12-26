-- Dated, provenance-preserving aquaculture holdings.
-- Supports a shared cohort distributed across multiple units and estimated or confirmed counts.
CREATE TYPE "AquacultureQuantityStatus" AS ENUM ('ESTIMATED', 'CONFIRMED', 'UNKNOWN');
CREATE TYPE "AquacultureHoldingState" AS ENUM ('PRESENT', 'EMPTY', 'UNKNOWN');
CREATE TYPE "AquacultureSnapshotVerification" AS ENUM ('UNVERIFIED', 'USER_CONFIRMED', 'INDEPENDENTLY_VERIFIED');

CREATE TABLE "AquacultureStockCohort" (
  "id" TEXT PRIMARY KEY,
  "divisionId" TEXT NOT NULL REFERENCES "Division"("id") ON DELETE RESTRICT,
  "label" TEXT NOT NULL,
  "species" TEXT NOT NULL DEFAULT 'Catfish',
  "stage" TEXT NOT NULL,
  "provenance" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AquacultureStockCohort_division_label_key" UNIQUE ("divisionId", "label")
);

CREATE TABLE "AquacultureHoldingsSnapshot" (
  "id" TEXT PRIMARY KEY,
  "divisionId" TEXT NOT NULL REFERENCES "Division"("id") ON DELETE RESTRICT,
  "asOf" TIMESTAMP(3) NOT NULL,
  "verification" "AquacultureSnapshotVerification" NOT NULL DEFAULT 'UNVERIFIED',
  "source" JSONB NOT NULL,
  "verifiedById" TEXT REFERENCES "User"("id") ON DELETE SET NULL,
  "verifiedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AquacultureHoldingsSnapshot_division_asOf_key" UNIQUE ("divisionId", "asOf")
);

CREATE TABLE "AquacultureHolding" (
  "id" TEXT PRIMARY KEY,
  "snapshotId" TEXT NOT NULL REFERENCES "AquacultureHoldingsSnapshot"("id") ON DELETE CASCADE,
  "unitId" TEXT NOT NULL REFERENCES "AquacultureUnit"("id") ON DELETE RESTRICT,
  "cohortId" TEXT REFERENCES "AquacultureStockCohort"("id") ON DELETE RESTRICT,
  "state" "AquacultureHoldingState" NOT NULL,
  "quantity" DECIMAL(14,2),
  "quantityStatus" "AquacultureQuantityStatus" NOT NULL DEFAULT 'UNKNOWN',
  "stage" TEXT,
  "sexComposition" JSONB,
  "notes" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AquacultureHolding_state_cohort_check" CHECK (
    ("state" = 'PRESENT' AND "cohortId" IS NOT NULL AND "quantity" IS NOT NULL AND "quantity" > 0)
    OR ("state" = 'EMPTY' AND "cohortId" IS NULL AND "quantity" = 0 AND "quantityStatus" = 'CONFIRMED')
    OR ("state" = 'UNKNOWN' AND "quantity" IS NULL)
  ),
  CONSTRAINT "AquacultureHolding_quantity_status_check" CHECK (
    ("quantity" IS NULL AND "quantityStatus" = 'UNKNOWN')
    OR ("quantity" IS NOT NULL AND "quantityStatus" IN ('ESTIMATED', 'CONFIRMED'))
  ),
  CONSTRAINT "AquacultureHolding_snapshot_unit_cohort_key" UNIQUE ("snapshotId", "unitId", "cohortId")
);

CREATE INDEX "AquacultureStockCohort_divisionId_idx" ON "AquacultureStockCohort"("divisionId");
CREATE INDEX "AquacultureHoldingsSnapshot_division_asOf_idx" ON "AquacultureHoldingsSnapshot"("divisionId", "asOf");
CREATE INDEX "AquacultureHolding_unitId_snapshotId_idx" ON "AquacultureHolding"("unitId", "snapshotId");
CREATE INDEX "AquacultureHolding_cohortId_idx" ON "AquacultureHolding"("cohortId");

-- The production schema was initially provisioned manually before this migration was registered.
-- IF NOT EXISTS makes the migration safe against that already-present column while still
-- creating it on a clean database after the table definition above.
ALTER TABLE "AquacultureHolding" ADD COLUMN IF NOT EXISTS "stage" TEXT;
