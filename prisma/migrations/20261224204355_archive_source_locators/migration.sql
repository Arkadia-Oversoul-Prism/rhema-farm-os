-- AlterTable
ALTER TABLE "HistoricalImportItem" ADD COLUMN     "sourceFile" TEXT,
ADD COLUMN     "sourceLine" INTEGER,
ADD COLUMN     "sourceRow" INTEGER,
ADD COLUMN     "sourceRowHash" TEXT;

-- AlterTable
ALTER TABLE "HistoricalReconstructionRecord" ADD COLUMN     "importedById" TEXT,
ADD COLUMN     "sourceFile" TEXT,
ADD COLUMN     "sourceLine" INTEGER,
ADD COLUMN     "sourceRow" INTEGER,
ADD COLUMN     "sourceRowHash" TEXT;

-- CreateIndex
CREATE INDEX "HistoricalImportItem_batchId_dataset_idx" ON "HistoricalImportItem"("batchId", "dataset");

-- CreateIndex
CREATE INDEX "HistoricalImportItem_sourceFile_sourceRow_idx" ON "HistoricalImportItem"("sourceFile", "sourceRow");

-- CreateIndex
CREATE INDEX "HistoricalReconstructionRecord_batchId_dataset_idx" ON "HistoricalReconstructionRecord"("batchId", "dataset");

-- CreateIndex
CREATE INDEX "HistoricalReconstructionRecord_sourceFile_sourceRow_idx" ON "HistoricalReconstructionRecord"("sourceFile", "sourceRow");
