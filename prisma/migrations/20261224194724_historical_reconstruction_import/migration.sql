-- CreateEnum
CREATE TYPE "HistoricalImportStatus" AS ENUM ('PREVIEWED', 'APPROVED', 'EXECUTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "HistoricalImportClassification" AS ENUM ('IMPORTABLE_AFTER_CONFIRMATION', 'REQUIRES_MISSING_INFORMATION', 'UNSUPPORTED_BY_CURRENT_SCHEMA', 'CONFLICT_REQUIRES_HUMAN_REVIEW', 'REFERENCE_ONLY', 'NOT_AN_OPERATIONAL_FACT');

-- CreateTable
CREATE TABLE "HistoricalImportBatch" (
    "id" TEXT NOT NULL,
    "sourcePackage" TEXT NOT NULL,
    "sourceChecksum" TEXT NOT NULL,
    "status" "HistoricalImportStatus" NOT NULL DEFAULT 'PREVIEWED',
    "sourceFiles" JSONB NOT NULL,
    "counts" JSONB NOT NULL,
    "recordCount" INTEGER NOT NULL,
    "createdById" TEXT NOT NULL,
    "approvedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "executedById" TEXT,
    "executedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HistoricalImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HistoricalImportItem" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "reconId" TEXT NOT NULL,
    "dataset" TEXT NOT NULL,
    "recordType" TEXT NOT NULL,
    "classification" "HistoricalImportClassification" NOT NULL,
    "importKey" TEXT NOT NULL,
    "potentialDestination" TEXT,
    "humanConfirmationRequired" BOOLEAN NOT NULL,
    "sourceClass" TEXT NOT NULL,
    "confidence" TEXT NOT NULL,
    "reconciliationStatus" TEXT NOT NULL,
    "reconciliationRef" TEXT,
    "missingFields" JSONB NOT NULL,
    "conflicts" JSONB NOT NULL,
    "sourceData" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HistoricalImportItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HistoricalReconstructionRecord" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "reconId" TEXT NOT NULL,
    "dataset" TEXT NOT NULL,
    "recordType" TEXT NOT NULL,
    "classification" "HistoricalImportClassification" NOT NULL,
    "importKey" TEXT NOT NULL,
    "potentialDestination" TEXT,
    "humanConfirmationRequired" BOOLEAN NOT NULL,
    "sourceClass" TEXT NOT NULL,
    "confidence" TEXT NOT NULL,
    "reconciliationStatus" TEXT NOT NULL,
    "reconciliationRef" TEXT,
    "missingFields" JSONB NOT NULL,
    "conflicts" JSONB NOT NULL,
    "sourceData" JSONB NOT NULL,
    "promotedEntityType" TEXT,
    "promotedEntityId" TEXT,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HistoricalReconstructionRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "HistoricalImportBatch_sourceChecksum_key" ON "HistoricalImportBatch"("sourceChecksum");

-- CreateIndex
CREATE INDEX "HistoricalImportBatch_status_createdAt_idx" ON "HistoricalImportBatch"("status", "createdAt");

-- CreateIndex
CREATE INDEX "HistoricalImportItem_batchId_classification_idx" ON "HistoricalImportItem"("batchId", "classification");

-- CreateIndex
CREATE INDEX "HistoricalImportItem_importKey_idx" ON "HistoricalImportItem"("importKey");

-- CreateIndex
CREATE UNIQUE INDEX "HistoricalImportItem_batchId_reconId_key" ON "HistoricalImportItem"("batchId", "reconId");

-- CreateIndex
CREATE UNIQUE INDEX "HistoricalReconstructionRecord_importKey_key" ON "HistoricalReconstructionRecord"("importKey");

-- CreateIndex
CREATE INDEX "HistoricalReconstructionRecord_dataset_importedAt_idx" ON "HistoricalReconstructionRecord"("dataset", "importedAt");

-- CreateIndex
CREATE INDEX "HistoricalReconstructionRecord_classification_idx" ON "HistoricalReconstructionRecord"("classification");

-- CreateIndex
CREATE UNIQUE INDEX "HistoricalReconstructionRecord_batchId_reconId_key" ON "HistoricalReconstructionRecord"("batchId", "reconId");

-- AddForeignKey
ALTER TABLE "HistoricalImportItem" ADD CONSTRAINT "HistoricalImportItem_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "HistoricalImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HistoricalReconstructionRecord" ADD CONSTRAINT "HistoricalReconstructionRecord_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "HistoricalImportBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
