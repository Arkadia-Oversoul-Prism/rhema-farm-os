-- Procurement and suppliers (directive domain 8). Additive only: one enum, three new
-- tables, one nullable column on `InventoryMovement` and its foreign key. Nothing is
-- dropped, retyped or back-filled, so existing rows keep their meaning.
--
-- `Supplier` is left untouched. It records the party and predates the organisational
-- model; the tenant-scoped thing is the engagement, which belongs to one division.
--
-- `PurchaseOrder` stores no received quantity. What has arrived is derived from the
-- inventory ledger through `InventoryMovement.purchaseOrderLineId`, so an order and the
-- stock it produced cannot disagree, and a receipt is a ledger row rather than a
-- status change.

-- CreateEnum
CREATE TYPE "PurchaseOrderStatus" AS ENUM ('PLANNED', 'PENDING', 'APPROVED', 'REJECTED', 'ABORTED', 'COMPLETED');

-- AlterTable
ALTER TABLE "InventoryMovement" ADD COLUMN "purchaseOrderLineId" TEXT;

-- CreateTable
CREATE TABLE "SupplierEngagement" (
    "id" TEXT NOT NULL,
    "divisionId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "accountRef" TEXT,
    "paymentTermsDays" INTEGER,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "suspendedAt" TIMESTAMP(3),
    "suspendedReason" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupplierEngagement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseOrder" (
    "id" TEXT NOT NULL,
    "divisionId" TEXT NOT NULL,
    "engagementId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "status" "PurchaseOrderStatus" NOT NULL DEFAULT 'PLANNED',
    "currency" TEXT NOT NULL,
    "expectedAt" TIMESTAMP(3),
    "notes" TEXT,
    "requestedById" TEXT,
    "submittedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PurchaseOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PurchaseOrderLine" (
    "id" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "inventoryItemId" TEXT,
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(14,3) NOT NULL,
    "unit" TEXT NOT NULL,
    "unitPrice" DECIMAL(14,2) NOT NULL,
    "notes" TEXT,

    CONSTRAINT "PurchaseOrderLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SupplierEngagement_divisionId_isActive_idx" ON "SupplierEngagement"("divisionId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierEngagement_divisionId_supplierId_key" ON "SupplierEngagement"("divisionId", "supplierId");

-- CreateIndex
CREATE INDEX "PurchaseOrder_divisionId_status_idx" ON "PurchaseOrder"("divisionId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PurchaseOrder_divisionId_reference_key" ON "PurchaseOrder"("divisionId", "reference");

-- CreateIndex
CREATE INDEX "PurchaseOrderLine_purchaseOrderId_idx" ON "PurchaseOrderLine"("purchaseOrderId");

-- CreateIndex
CREATE INDEX "InventoryMovement_purchaseOrderLineId_idx" ON "InventoryMovement"("purchaseOrderLineId");

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_purchaseOrderLineId_fkey" FOREIGN KEY ("purchaseOrderLineId") REFERENCES "PurchaseOrderLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierEngagement" ADD CONSTRAINT "SupplierEngagement_divisionId_fkey" FOREIGN KEY ("divisionId") REFERENCES "Division"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierEngagement" ADD CONSTRAINT "SupplierEngagement_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_divisionId_fkey" FOREIGN KEY ("divisionId") REFERENCES "Division"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrder" ADD CONSTRAINT "PurchaseOrder_engagementId_fkey" FOREIGN KEY ("engagementId") REFERENCES "SupplierEngagement"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "PurchaseOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PurchaseOrderLine" ADD CONSTRAINT "PurchaseOrderLine_inventoryItemId_fkey" FOREIGN KEY ("inventoryItemId") REFERENCES "InventoryItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
