-- Production and harvest records. Additive only: two new enums and one new
-- table. No existing column is dropped, retyped or back-filled, so every
-- existing row keeps its meaning.
--
-- `quantity` is nullable and `quantityStatus` defaults to UNKNOWN because a
-- harvest that was observed but not measured is unknown, not zero. Storing 0
-- would silently enter a production total that nobody measured.

-- CreateEnum
CREATE TYPE "HarvestProvenance" AS ENUM ('PRIMARY', 'RECONSTRUCTED', 'IMPORTED', 'DERIVED');

-- CreateEnum
CREATE TYPE "HarvestQuantityStatus" AS ENUM ('MEASURED', 'ESTIMATED', 'UNKNOWN');

-- CreateTable
CREATE TABLE "HarvestRecord" (
    "id" TEXT NOT NULL,
    "divisionId" TEXT NOT NULL,
    "locationId" TEXT,
    "cycleId" TEXT,
    "product" TEXT NOT NULL,
    "harvestedAt" TIMESTAMP(3) NOT NULL,
    "quantity" DECIMAL(14,2),
    "quantityUnit" TEXT,
    "quantityStatus" "HarvestQuantityStatus" NOT NULL DEFAULT 'UNKNOWN',
    "provenance" "HarvestProvenance" NOT NULL,
    "verification" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "sourceRef" TEXT,
    "notes" TEXT,
    "recordedById" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HarvestRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "HarvestRecord_divisionId_harvestedAt_idx" ON "HarvestRecord"("divisionId", "harvestedAt");

-- CreateIndex
CREATE INDEX "HarvestRecord_cycleId_idx" ON "HarvestRecord"("cycleId");

-- CreateIndex
CREATE INDEX "HarvestRecord_provenance_verification_idx" ON "HarvestRecord"("provenance", "verification");

-- AddForeignKey
ALTER TABLE "HarvestRecord" ADD CONSTRAINT "HarvestRecord_divisionId_fkey" FOREIGN KEY ("divisionId") REFERENCES "Division"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HarvestRecord" ADD CONSTRAINT "HarvestRecord_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HarvestRecord" ADD CONSTRAINT "HarvestRecord_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "AquacultureCycle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HarvestRecord" ADD CONSTRAINT "HarvestRecord_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HarvestRecord" ADD CONSTRAINT "HarvestRecord_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
