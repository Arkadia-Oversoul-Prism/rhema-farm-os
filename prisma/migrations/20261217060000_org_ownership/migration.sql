-- Organisation ownership for records that can exist without a division.
-- Ownership is derived only from unambiguous relations. Ambiguous historical
-- rows abort the migration for explicit reconciliation.

ALTER TABLE "Asset" ADD COLUMN "orgId" TEXT;
ALTER TABLE "FinishedGood" ADD COLUMN "orgId" TEXT;
ALTER TABLE "Product" ADD COLUMN "orgId" TEXT;
ALTER TABLE "StockMovement" ADD COLUMN "orgId" TEXT;
ALTER TABLE "Transaction" ADD COLUMN "orgId" TEXT;

DO $$
DECLARE
  org_count integer;
  sole_org text;
  unresolved integer;
BEGIN
  SELECT count(*), min("id") INTO org_count, sole_org FROM "Organisation";

  -- Reject records whose existing relations point at different organisations.
  IF EXISTS (
    SELECT 1
    FROM "Asset" a
    JOIN "Division" d ON d."id" = a."divisionId"
    JOIN "User" u ON u."id" = a."createdById"
    WHERE d."orgId" <> u."orgId"
  ) THEN
    RAISE EXCEPTION 'Asset rows have conflicting division and creator organisations. Reconcile them explicitly before migrating.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "Product" p
    JOIN "Division" d ON d."id" = p."divisionId"
    JOIN "FinishedGood" fg ON fg."productId" = p."id"
    JOIN "Division" fd ON fd."id" = fg."divisionId"
    WHERE fd."orgId" <> d."orgId"
  ) OR EXISTS (
    SELECT 1
    FROM "Product" p
    JOIN "Division" d ON d."id" = p."divisionId"
    JOIN "OrderItem" oi ON oi."productId" = p."id"
    JOIN "Order" o ON o."id" = oi."orderId"
    JOIN "Division" od ON od."id" = o."divisionId"
    WHERE od."orgId" <> d."orgId"
  ) THEN
    RAISE EXCEPTION 'Product rows have conflicting division, finished-good or order organisations. Reconcile them explicitly before migrating.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "FinishedGood" fg
    JOIN "Division" d ON d."id" = fg."divisionId"
    JOIN "Product" p ON p."id" = fg."productId"
    JOIN "Division" pd ON pd."id" = p."divisionId"
    WHERE pd."orgId" <> d."orgId"
  ) OR EXISTS (
    SELECT 1
    FROM "FinishedGood" fg
    JOIN "Division" d ON d."id" = fg."divisionId"
    JOIN "StockMovement" sm ON sm."finishedGoodId" = fg."id"
    JOIN "Division" sd ON sd."id" = sm."divisionId"
    WHERE sd."orgId" <> d."orgId"
  ) THEN
    RAISE EXCEPTION 'Finished-good rows have conflicting division, product or stock-movement organisations. Reconcile them explicitly before migrating.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "Transaction" t
    JOIN "Division" d ON d."id" = t."divisionId"
    JOIN "User" u ON u."id" = t."recordedById"
    WHERE d."orgId" <> u."orgId"
  ) OR EXISTS (
    SELECT 1
    FROM "Transaction" t
    JOIN "Division" d ON d."id" = t."divisionId"
    JOIN "Order" o ON o."id" = t."orderId"
    JOIN "Division" od ON od."id" = o."divisionId"
    WHERE od."orgId" <> d."orgId"
  ) THEN
    RAISE EXCEPTION 'Transaction rows have conflicting division, recorder or order organisations. Reconcile them explicitly before migrating.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "StockMovement" sm
    JOIN "Division" d ON d."id" = sm."divisionId"
    JOIN "Ingredient" i ON i."id" = sm."ingredientId"
    WHERE i."orgId" <> d."orgId"
  ) OR EXISTS (
    SELECT 1
    FROM "StockMovement" sm
    JOIN "Division" d ON d."id" = sm."divisionId"
    JOIN "FinishedGood" fg ON fg."id" = sm."finishedGoodId"
    WHERE fg."orgId" IS NOT NULL AND fg."orgId" <> d."orgId"
  ) OR EXISTS (
    SELECT 1
    FROM "StockMovement" sm
    JOIN "Division" d ON d."id" = sm."divisionId"
    JOIN "User" u ON u."id" = sm."recordedById"
    WHERE u."orgId" <> d."orgId"
  ) THEN
    RAISE EXCEPTION 'Stock-movement rows have conflicting division, ingredient, finished-good or recorder organisations. Reconcile them explicitly before migrating.';
  END IF;

  -- Derive from the strongest available relation, never from creation order.
  UPDATE "Asset" a SET "orgId" = d."orgId"
    FROM "Division" d WHERE a."divisionId" = d."id" AND a."orgId" IS NULL;
  UPDATE "Asset" a SET "orgId" = u."orgId"
    FROM "User" u WHERE a."createdById" = u."id" AND a."orgId" IS NULL;

  UPDATE "Product" p SET "orgId" = d."orgId"
    FROM "Division" d WHERE p."divisionId" = d."id" AND p."orgId" IS NULL;
  UPDATE "Product" p SET "orgId" = d."orgId"
    FROM "FinishedGood" fg JOIN "Division" d ON d."id" = fg."divisionId"
    WHERE fg."productId" = p."id" AND p."orgId" IS NULL;
  UPDATE "Product" p SET "orgId" = d."orgId"
    FROM "OrderItem" oi JOIN "Order" o ON o."id" = oi."orderId" JOIN "Division" d ON d."id" = o."divisionId"
    WHERE oi."productId" = p."id" AND p."orgId" IS NULL;

  UPDATE "FinishedGood" fg SET "orgId" = d."orgId"
    FROM "Division" d WHERE fg."divisionId" = d."id" AND fg."orgId" IS NULL;
  UPDATE "FinishedGood" fg SET "orgId" = p."orgId"
    FROM "Product" p WHERE fg."productId" = p."id" AND fg."orgId" IS NULL;
  UPDATE "FinishedGood" fg SET "orgId" = d."orgId"
    FROM "StockMovement" sm JOIN "Division" d ON d."id" = sm."divisionId"
    WHERE sm."finishedGoodId" = fg."id" AND fg."orgId" IS NULL;

  UPDATE "Transaction" t SET "orgId" = d."orgId"
    FROM "Division" d WHERE t."divisionId" = d."id" AND t."orgId" IS NULL;
  UPDATE "Transaction" t SET "orgId" = u."orgId"
    FROM "User" u WHERE t."recordedById" = u."id" AND t."orgId" IS NULL;
  UPDATE "Transaction" t SET "orgId" = d."orgId"
    FROM "Order" o JOIN "Division" d ON d."id" = o."divisionId"
    WHERE t."orderId" = o."id" AND t."orgId" IS NULL;

  UPDATE "StockMovement" sm SET "orgId" = d."orgId"
    FROM "Division" d WHERE sm."divisionId" = d."id" AND sm."orgId" IS NULL;
  UPDATE "StockMovement" sm SET "orgId" = i."orgId"
    FROM "Ingredient" i WHERE sm."ingredientId" = i."id" AND sm."orgId" IS NULL;
  UPDATE "StockMovement" sm SET "orgId" = fg."orgId"
    FROM "FinishedGood" fg WHERE sm."finishedGoodId" = fg."id" AND fg."orgId" IS NOT NULL AND sm."orgId" IS NULL;
  UPDATE "StockMovement" sm SET "orgId" = u."orgId"
    FROM "User" u WHERE sm."recordedById" = u."id" AND sm."orgId" IS NULL;

  IF org_count = 0 THEN
    SELECT
      (SELECT count(*) FROM "Asset") +
      (SELECT count(*) FROM "FinishedGood") +
      (SELECT count(*) FROM "Product") +
      (SELECT count(*) FROM "StockMovement") +
      (SELECT count(*) FROM "Transaction")
    INTO unresolved;
    IF unresolved > 0 THEN
      RAISE EXCEPTION 'Cannot assign existing records: no Organisation exists. Create an Organisation or map the rows explicitly.';
    END IF;
  ELSIF org_count = 1 THEN
    UPDATE "Asset" SET "orgId" = sole_org WHERE "orgId" IS NULL;
    UPDATE "FinishedGood" SET "orgId" = sole_org WHERE "orgId" IS NULL;
    UPDATE "Product" SET "orgId" = sole_org WHERE "orgId" IS NULL;
    UPDATE "StockMovement" SET "orgId" = sole_org WHERE "orgId" IS NULL;
    UPDATE "Transaction" SET "orgId" = sole_org WHERE "orgId" IS NULL;
  ELSE
    SELECT
      (SELECT count(*) FROM "Asset" WHERE "orgId" IS NULL) +
      (SELECT count(*) FROM "FinishedGood" WHERE "orgId" IS NULL) +
      (SELECT count(*) FROM "Product" WHERE "orgId" IS NULL) +
      (SELECT count(*) FROM "StockMovement" WHERE "orgId" IS NULL) +
      (SELECT count(*) FROM "Transaction" WHERE "orgId" IS NULL)
    INTO unresolved;
    IF unresolved > 0 THEN
      RAISE EXCEPTION 'Cannot assign existing records to multiple organisations without an explicit mapping (% unresolved rows).', unresolved;
    END IF;
  END IF;
END $$;

ALTER TABLE "Asset" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "FinishedGood" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "Product" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "StockMovement" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "Transaction" ALTER COLUMN "orgId" SET NOT NULL;

CREATE INDEX "Asset_orgId_divisionId_idx" ON "Asset"("orgId", "divisionId");
CREATE INDEX "FinishedGood_orgId_divisionId_idx" ON "FinishedGood"("orgId", "divisionId");
CREATE INDEX "Product_orgId_isActive_idx" ON "Product"("orgId", "isActive");
CREATE INDEX "StockMovement_orgId_occurredAt_idx" ON "StockMovement"("orgId", "occurredAt");
CREATE INDEX "Transaction_orgId_occurredAt_idx" ON "Transaction"("orgId", "occurredAt");

ALTER TABLE "Asset" ADD CONSTRAINT "Asset_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "FinishedGood" ADD CONSTRAINT "FinishedGood_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Product" ADD CONSTRAINT "Product_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
