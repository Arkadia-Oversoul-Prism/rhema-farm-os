-- Land, facilities and infrastructure register. Additive only: three new enums,
-- nullable facility attributes on the existing Location register, and the
-- maintenance history table. No existing column is dropped, retyped or
-- back-filled, so every existing Location row keeps its meaning.

-- CreateEnum
CREATE TYPE "FacilityType" AS ENUM ('LAND_PARCEL', 'ZONE', 'POND', 'HUTCHERY', 'KENNEL', 'SHED', 'FEED_MILL', 'STORE', 'OFFICE', 'OTHER');

-- CreateEnum
CREATE TYPE "FacilityStatus" AS ENUM ('OPERATIONAL', 'UNDER_MAINTENANCE', 'DECOMMISSIONED');

-- CreateEnum
CREATE TYPE "MaintenanceKind" AS ENUM ('INSPECTION', 'REPAIR', 'UPGRADE', 'CLEANING');

-- AlterTable
ALTER TABLE "Location" ADD COLUMN     "areaHectares" DECIMAL(12,4),
ADD COLUMN     "capacityUnit" TEXT,
ADD COLUMN     "facilityType" "FacilityType",
ADD COLUMN     "nominalCapacity" INTEGER,
ADD COLUMN     "parentId" TEXT,
ADD COLUMN     "status" "FacilityStatus" NOT NULL DEFAULT 'OPERATIONAL';

-- CreateTable
CREATE TABLE "FacilityMaintenance" (
    "id" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "kind" "MaintenanceKind" NOT NULL,
    "performedAt" TIMESTAMP(3) NOT NULL,
    "summary" TEXT NOT NULL,
    "verification" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "sourceRef" TEXT,
    "recordedById" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FacilityMaintenance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FacilityMaintenance_locationId_performedAt_idx" ON "FacilityMaintenance"("locationId", "performedAt");

-- CreateIndex
CREATE INDEX "FacilityMaintenance_verification_idx" ON "FacilityMaintenance"("verification");

-- CreateIndex
CREATE INDEX "Location_parentId_idx" ON "Location"("parentId");

-- CreateIndex
CREATE INDEX "Location_divisionId_facilityType_idx" ON "Location"("divisionId", "facilityType");

-- AddForeignKey
ALTER TABLE "Location" ADD CONSTRAINT "Location_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Location"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FacilityMaintenance" ADD CONSTRAINT "FacilityMaintenance_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Location"("id") ON DELETE CASCADE ON UPDATE CASCADE;
