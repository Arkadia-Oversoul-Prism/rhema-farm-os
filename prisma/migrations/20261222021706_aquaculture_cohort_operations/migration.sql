-- CreateEnum
CREATE TYPE "RecountMethod" AS ENUM ('VERIFIED_COUNT', 'ESTIMATED_COUNT');

-- CreateEnum
CREATE TYPE "FeedingStatus" AS ENUM ('FED', 'PARTIAL', 'NOT_FED');

-- AlterTable
ALTER TABLE "AquacultureIncident" ADD COLUMN     "cohortId" TEXT;

-- AlterTable
ALTER TABLE "MortalityRecord" ADD COLUMN     "inspectionId" TEXT;

-- CreateTable
CREATE TABLE "AquacultureCohortRecount" (
    "id" TEXT NOT NULL,
    "cohortId" TEXT NOT NULL,
    "previousQuantity" INTEGER NOT NULL,
    "resultingQuantity" INTEGER NOT NULL,
    "difference" INTEGER NOT NULL,
    "method" "RecountMethod" NOT NULL,
    "methodDetails" TEXT,
    "reason" TEXT,
    "recountedAt" TIMESTAMP(3) NOT NULL,
    "recordedById" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AquacultureCohortRecount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AquacultureInspection" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "cycleId" TEXT,
    "cohortId" TEXT,
    "inspectedAt" TIMESTAMP(3) NOT NULL,
    "mortalityCount" INTEGER NOT NULL,
    "notes" TEXT,
    "recordedById" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AquacultureInspection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AquacultureFeedingEvent" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "cycleId" TEXT,
    "cohortId" TEXT,
    "fedAt" TIMESTAMP(3) NOT NULL,
    "feedType" TEXT NOT NULL,
    "quantity" DECIMAL(12,3) NOT NULL,
    "quantityUnit" TEXT NOT NULL,
    "status" "FeedingStatus" NOT NULL,
    "reason" TEXT,
    "notes" TEXT,
    "recordedById" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AquacultureFeedingEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AquacultureTreatment" (
    "id" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "cycleId" TEXT,
    "cohortId" TEXT,
    "incidentId" TEXT,
    "name" TEXT NOT NULL,
    "activeIngredient" TEXT,
    "doseAmount" DECIMAL(12,3),
    "doseUnit" TEXT,
    "concentration" DECIMAL(12,3),
    "concentrationUnit" TEXT,
    "applicationMethod" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "withdrawalDays" INTEGER,
    "withdrawalUntil" TIMESTAMP(3),
    "reason" TEXT NOT NULL,
    "notes" TEXT,
    "recordedById" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AquacultureTreatment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_AquacultureIncidentToMedia" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,

    CONSTRAINT "_AquacultureIncidentToMedia_AB_pkey" PRIMARY KEY ("A","B")
);

-- CreateIndex
CREATE UNIQUE INDEX "AquacultureCohortRecount_idempotencyKey_key" ON "AquacultureCohortRecount"("idempotencyKey");

-- CreateIndex
CREATE INDEX "AquacultureCohortRecount_cohortId_recountedAt_idx" ON "AquacultureCohortRecount"("cohortId", "recountedAt");

-- CreateIndex
CREATE UNIQUE INDEX "AquacultureInspection_idempotencyKey_key" ON "AquacultureInspection"("idempotencyKey");

-- CreateIndex
CREATE INDEX "AquacultureInspection_unitId_inspectedAt_idx" ON "AquacultureInspection"("unitId", "inspectedAt");

-- CreateIndex
CREATE INDEX "AquacultureInspection_cohortId_inspectedAt_idx" ON "AquacultureInspection"("cohortId", "inspectedAt");

-- CreateIndex
CREATE UNIQUE INDEX "AquacultureFeedingEvent_idempotencyKey_key" ON "AquacultureFeedingEvent"("idempotencyKey");

-- CreateIndex
CREATE INDEX "AquacultureFeedingEvent_unitId_fedAt_idx" ON "AquacultureFeedingEvent"("unitId", "fedAt");

-- CreateIndex
CREATE INDEX "AquacultureFeedingEvent_cohortId_fedAt_idx" ON "AquacultureFeedingEvent"("cohortId", "fedAt");

-- CreateIndex
CREATE UNIQUE INDEX "AquacultureTreatment_idempotencyKey_key" ON "AquacultureTreatment"("idempotencyKey");

-- CreateIndex
CREATE INDEX "AquacultureTreatment_unitId_startedAt_idx" ON "AquacultureTreatment"("unitId", "startedAt");

-- CreateIndex
CREATE INDEX "AquacultureTreatment_cohortId_startedAt_idx" ON "AquacultureTreatment"("cohortId", "startedAt");

-- CreateIndex
CREATE INDEX "AquacultureTreatment_incidentId_idx" ON "AquacultureTreatment"("incidentId");

-- CreateIndex
CREATE INDEX "_AquacultureIncidentToMedia_B_index" ON "_AquacultureIncidentToMedia"("B");

-- CreateIndex
CREATE INDEX "AquacultureIncident_cohortId_startedAt_idx" ON "AquacultureIncident"("cohortId", "startedAt");

-- CreateIndex
CREATE INDEX "MortalityRecord_cohortId_occurredAt_idx" ON "MortalityRecord"("cohortId", "occurredAt");

-- CreateIndex
CREATE INDEX "MortalityRecord_inspectionId_idx" ON "MortalityRecord"("inspectionId");

-- AddForeignKey
ALTER TABLE "MortalityRecord" ADD CONSTRAINT "MortalityRecord_inspectionId_fkey" FOREIGN KEY ("inspectionId") REFERENCES "AquacultureInspection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AquacultureIncident" ADD CONSTRAINT "AquacultureIncident_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "FishCohort"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AquacultureCohortRecount" ADD CONSTRAINT "AquacultureCohortRecount_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "FishCohort"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AquacultureInspection" ADD CONSTRAINT "AquacultureInspection_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "AquacultureUnit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AquacultureInspection" ADD CONSTRAINT "AquacultureInspection_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "AquacultureCycle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AquacultureInspection" ADD CONSTRAINT "AquacultureInspection_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "FishCohort"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AquacultureFeedingEvent" ADD CONSTRAINT "AquacultureFeedingEvent_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "AquacultureUnit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AquacultureFeedingEvent" ADD CONSTRAINT "AquacultureFeedingEvent_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "AquacultureCycle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AquacultureFeedingEvent" ADD CONSTRAINT "AquacultureFeedingEvent_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "FishCohort"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AquacultureTreatment" ADD CONSTRAINT "AquacultureTreatment_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "AquacultureUnit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AquacultureTreatment" ADD CONSTRAINT "AquacultureTreatment_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "AquacultureCycle"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AquacultureTreatment" ADD CONSTRAINT "AquacultureTreatment_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "FishCohort"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AquacultureTreatment" ADD CONSTRAINT "AquacultureTreatment_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "AquacultureIncident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_AquacultureIncidentToMedia" ADD CONSTRAINT "_AquacultureIncidentToMedia_A_fkey" FOREIGN KEY ("A") REFERENCES "AquacultureIncident"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_AquacultureIncidentToMedia" ADD CONSTRAINT "_AquacultureIncidentToMedia_B_fkey" FOREIGN KEY ("B") REFERENCES "Media"("id") ON DELETE CASCADE ON UPDATE CASCADE;
