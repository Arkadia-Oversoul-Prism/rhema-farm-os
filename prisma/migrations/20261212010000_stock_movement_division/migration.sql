-- Attribute stock movements to a division so feed inventory reads can be scoped.
ALTER TABLE "StockMovement" ADD COLUMN "divisionId" TEXT;

CREATE INDEX "StockMovement_divisionId_occurredAt_idx" ON "StockMovement"("divisionId", "occurredAt");

ALTER TABLE "StockMovement"
  ADD CONSTRAINT "StockMovement_divisionId_fkey"
  FOREIGN KEY ("divisionId") REFERENCES "Division"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
