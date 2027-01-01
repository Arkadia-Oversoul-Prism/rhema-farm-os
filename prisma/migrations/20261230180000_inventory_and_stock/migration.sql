-- Inventory and stock (directive domain 7). Additive only: two enums and two new
-- tables. No existing column is dropped, retyped or back-filled.
--
-- `InventoryItem` deliberately has no `quantity` column. Stock is a ledger: the
-- balance is the sum of the item's movements, so a correction is a new row and
-- history is never overwritten. A stored balance would also have to be
-- maintained by every write path, and the first path that forgets it would
-- silently report stock the farm does not have.

-- CreateEnum
CREATE TYPE "InventoryMovementKind" AS ENUM ('RECEIPT', 'SURPLUS', 'ISSUE', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "InventoryProvenance" AS ENUM ('PRIMARY', 'RECONSTRUCTED', 'IMPORTED', 'DERIVED');

-- CreateTable
CREATE TABLE "InventoryItem" (
    "id" TEXT NOT NULL,
    "divisionId" TEXT NOT NULL,
    "sku" TEXT,
    "name" TEXT NOT NULL,
    "category" TEXT,
    "unit" TEXT NOT NULL,
    "reorderLevel" DECIMAL(14,3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryMovement" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "kind" "InventoryMovementKind" NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unit" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "provenance" "InventoryProvenance" NOT NULL,
    "verification" "VerificationStatus" NOT NULL DEFAULT 'PENDING',
    "sourceRef" TEXT,
    "notes" TEXT,
    "recordedById" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryMovement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InventoryItem_divisionId_name_idx" ON "InventoryItem"("divisionId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryItem_divisionId_sku_key" ON "InventoryItem"("divisionId", "sku");

-- CreateIndex
CREATE INDEX "InventoryMovement_itemId_occurredAt_idx" ON "InventoryMovement"("itemId", "occurredAt");

-- CreateIndex
CREATE INDEX "InventoryMovement_provenance_verification_idx" ON "InventoryMovement"("provenance", "verification");

-- AddForeignKey
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_divisionId_fkey" FOREIGN KEY ("divisionId") REFERENCES "Division"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
