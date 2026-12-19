-- DropIndex
DROP INDEX "Ingredient_name_key";

-- DropIndex
DROP INDEX "Recipe_name_version_key";

-- AlterTable
ALTER TABLE "AiRefreshToken" ADD COLUMN     "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "AuditEvent" ADD COLUMN     "orgId" TEXT;

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "orgId" TEXT;

-- AlterTable
ALTER TABLE "Ingredient" ADD COLUMN     "orgId" TEXT;

-- AlterTable
ALTER TABLE "Recipe" ADD COLUMN     "orgId" TEXT;

-- AlterTable
ALTER TABLE "Supplier" ADD COLUMN     "orgId" TEXT;

-- CreateTable
CREATE TABLE "AiAccessToken" (
    "id" TEXT NOT NULL,
    "jti" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "refreshTokenId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiAccessToken_pkey" PRIMARY KEY ("id")
);


-- Backfill existing rows only when ownership is unambiguous. Never assign
-- historical records to an arbitrary "first" organisation: with multiple
-- organisations, unresolved rows abort the migration for explicit mapping.
DO $$
DECLARE
  org_count integer;
  sole_org text;
  unresolved integer;
  conflict_ids text;
BEGIN
  -- Optional preflight mapping staged by scripts/reconcile-legacy-ownership.ts.
  -- The table is deliberately outside the Prisma datamodel; it is an operator
  -- reconciliation artifact, not application data.
  IF to_regclass('"_LegacyOrgMapping"') IS NOT NULL THEN
    UPDATE "Supplier" t SET "orgId" = m."orgId"
      FROM "_LegacyOrgMapping" m
      WHERE m."tableName" = 'Supplier' AND m."recordId" = t."id" AND t."orgId" IS NULL;
    UPDATE "Ingredient" t SET "orgId" = m."orgId"
      FROM "_LegacyOrgMapping" m
      WHERE m."tableName" = 'Ingredient' AND m."recordId" = t."id" AND t."orgId" IS NULL;
    UPDATE "Recipe" t SET "orgId" = m."orgId"
      FROM "_LegacyOrgMapping" m
      WHERE m."tableName" = 'Recipe' AND m."recordId" = t."id" AND t."orgId" IS NULL;
    UPDATE "Customer" t SET "orgId" = m."orgId"
      FROM "_LegacyOrgMapping" m
      WHERE m."tableName" = 'Customer' AND m."recordId" = t."id" AND t."orgId" IS NULL;
    UPDATE "AuditEvent" t SET "orgId" = m."orgId"
      FROM "_LegacyOrgMapping" m
      WHERE m."tableName" = 'AuditEvent' AND m."recordId" = t."id" AND t."orgId" IS NULL;

    IF EXISTS (
      SELECT 1 FROM "Supplier" t JOIN "_LegacyOrgMapping" m
        ON m."tableName" = 'Supplier' AND m."recordId" = t."id"
      WHERE t."orgId" IS NOT NULL AND t."orgId" <> m."orgId"
    ) OR EXISTS (
      SELECT 1 FROM "Ingredient" t JOIN "_LegacyOrgMapping" m
        ON m."tableName" = 'Ingredient' AND m."recordId" = t."id"
      WHERE t."orgId" IS NOT NULL AND t."orgId" <> m."orgId"
    ) OR EXISTS (
      SELECT 1 FROM "Recipe" t JOIN "_LegacyOrgMapping" m
        ON m."tableName" = 'Recipe' AND m."recordId" = t."id"
      WHERE t."orgId" IS NOT NULL AND t."orgId" <> m."orgId"
    ) OR EXISTS (
      SELECT 1 FROM "Customer" t JOIN "_LegacyOrgMapping" m
        ON m."tableName" = 'Customer' AND m."recordId" = t."id"
      WHERE t."orgId" IS NOT NULL AND t."orgId" <> m."orgId"
    ) THEN
      RAISE EXCEPTION 'Legacy ownership mapping conflicts with existing ownership. Reconcile the mapping table before migrating.';
    END IF;
  END IF;

  SELECT count(*), min("id") INTO org_count, sole_org FROM "Organisation";

  IF org_count = 0 THEN
    SELECT
      (SELECT count(*) FROM "Supplier") +
      (SELECT count(*) FROM "Ingredient") +
      (SELECT count(*) FROM "Recipe") +
      (SELECT count(*) FROM "Customer")
    INTO unresolved;
    IF unresolved > 0 THEN
      RAISE EXCEPTION 'Cannot assign existing master data: no Organisation exists. Create an Organisation or map the rows explicitly.';
    END IF;
  ELSIF org_count = 1 THEN
    UPDATE "Supplier" SET "orgId" = sole_org WHERE "orgId" IS NULL;
    UPDATE "Ingredient" SET "orgId" = sole_org WHERE "orgId" IS NULL;
    UPDATE "Recipe" SET "orgId" = sole_org WHERE "orgId" IS NULL;
    UPDATE "Customer" SET "orgId" = sole_org WHERE "orgId" IS NULL;
  ELSE
    -- Only derive ownership from an existing, unambiguous relation.
    UPDATE "Customer" c SET "orgId" = u."orgId"
      FROM "User" u WHERE c."createdById" = u."id" AND c."orgId" IS NULL;
    UPDATE "Recipe" r SET "orgId" = u."orgId"
      FROM "User" u WHERE r."createdById" = u."id" AND r."orgId" IS NULL;
    UPDATE "Ingredient" i SET "orgId" = s."orgId"
      FROM "Supplier" s WHERE i."supplierId" = s."id" AND i."orgId" IS NULL AND s."orgId" IS NOT NULL;

    SELECT
      (SELECT count(*) FROM "Supplier" WHERE "orgId" IS NULL) +
      (SELECT count(*) FROM "Ingredient" WHERE "orgId" IS NULL) +
      (SELECT count(*) FROM "Recipe" WHERE "orgId" IS NULL) +
      (SELECT count(*) FROM "Customer" WHERE "orgId" IS NULL)
    INTO unresolved;
    IF unresolved > 0 THEN
      RAISE EXCEPTION 'Cannot assign existing master data to multiple organisations without an explicit mapping (% unresolved rows).', unresolved;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Ingredient" i JOIN "Supplier" s ON s."id" = i."supplierId"
    WHERE i."orgId" IS NOT NULL AND s."orgId" IS NOT NULL AND i."orgId" <> s."orgId"
  ) THEN
    SELECT string_agg(i."id", ', ') INTO conflict_ids
      FROM "Ingredient" i JOIN "Supplier" s ON s."id" = i."supplierId"
      WHERE i."orgId" IS NOT NULL AND s."orgId" IS NOT NULL AND i."orgId" <> s."orgId";
    RAISE EXCEPTION 'Ingredient rows conflict with their supplier organisation: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Recipe" r JOIN "User" u ON u."id" = r."createdById"
    WHERE r."orgId" IS NOT NULL AND r."orgId" <> u."orgId"
  ) THEN
    SELECT string_agg(r."id", ', ') INTO conflict_ids
      FROM "Recipe" r JOIN "User" u ON u."id" = r."createdById"
      WHERE r."orgId" IS NOT NULL AND r."orgId" <> u."orgId";
    RAISE EXCEPTION 'Recipe rows conflict with their creator organisation: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Customer" c JOIN "User" u ON u."id" = c."createdById"
    WHERE c."orgId" IS NOT NULL AND c."orgId" <> u."orgId"
  ) THEN
    SELECT string_agg(c."id", ', ') INTO conflict_ids
      FROM "Customer" c JOIN "User" u ON u."id" = c."createdById"
      WHERE c."orgId" IS NOT NULL AND c."orgId" <> u."orgId";
    RAISE EXCEPTION 'Customer rows conflict with their creator organisation: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "RecipeItem" ri
    JOIN "Recipe" r ON r."id" = ri."recipeId"
    JOIN "Ingredient" i ON i."id" = ri."ingredientId"
    WHERE r."orgId" IS NOT NULL AND i."orgId" IS NOT NULL AND r."orgId" <> i."orgId"
  ) THEN
    SELECT string_agg(ri."id", ', ') INTO conflict_ids
      FROM "RecipeItem" ri
      JOIN "Recipe" r ON r."id" = ri."recipeId"
      JOIN "Ingredient" i ON i."id" = ri."ingredientId"
      WHERE r."orgId" IS NOT NULL AND i."orgId" IS NOT NULL AND r."orgId" <> i."orgId";
    RAISE EXCEPTION 'Recipe-item rows cross organisations: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  UPDATE "AuditEvent" a SET "orgId" = u."orgId"
    FROM "User" u WHERE a."actorId" = u."id" AND a."orgId" IS NULL;
  IF org_count = 1 THEN
    UPDATE "AuditEvent" SET "orgId" = sole_org WHERE "orgId" IS NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM "AuditEvent" a JOIN "User" u ON u."id" = a."actorId"
    WHERE a."orgId" IS NOT NULL AND a."orgId" <> u."orgId"
  ) THEN
    SELECT string_agg(a."id", ', ') INTO conflict_ids
      FROM "AuditEvent" a JOIN "User" u ON u."id" = a."actorId"
      WHERE a."orgId" IS NOT NULL AND a."orgId" <> u."orgId";
    RAISE EXCEPTION 'Audit-event rows conflict with their actor organisation: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  UPDATE "AiRefreshToken" r SET "scopes" = g."scopes"
    FROM "AiOAuthGrant" g
    WHERE r."grantId" = g."id" AND (r."scopes" IS NULL OR cardinality(r."scopes") = 0);
END $$;

-- Organisation ownership is mandatory for shared master data.
ALTER TABLE "Supplier" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "Ingredient" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "Recipe" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "Customer" ALTER COLUMN "orgId" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "AiAccessToken_jti_key" ON "AiAccessToken"("jti");

-- CreateIndex
CREATE INDEX "AiAccessToken_grantId_idx" ON "AiAccessToken"("grantId");

-- CreateIndex
CREATE INDEX "AiAccessToken_refreshTokenId_idx" ON "AiAccessToken"("refreshTokenId");

-- CreateIndex
CREATE INDEX "AiAccessToken_expiresAt_idx" ON "AiAccessToken"("expiresAt");

-- CreateIndex
CREATE INDEX "AiRefreshToken_grantId_revokedAt_idx" ON "AiRefreshToken"("grantId", "revokedAt");

-- CreateIndex
CREATE INDEX "AuditEvent_orgId_createdAt_idx" ON "AuditEvent"("orgId", "createdAt");

-- CreateIndex
CREATE INDEX "Customer_orgId_name_idx" ON "Customer"("orgId", "name");

-- CreateIndex
CREATE INDEX "Ingredient_orgId_name_idx" ON "Ingredient"("orgId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Ingredient_orgId_name_key" ON "Ingredient"("orgId", "name");

-- CreateIndex
CREATE INDEX "Recipe_orgId_name_idx" ON "Recipe"("orgId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Recipe_orgId_name_version_key" ON "Recipe"("orgId", "name", "version");

-- CreateIndex
CREATE INDEX "Supplier_orgId_name_idx" ON "Supplier"("orgId", "name");

-- AddForeignKey
ALTER TABLE "Supplier" ADD CONSTRAINT "Supplier_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Ingredient" ADD CONSTRAINT "Ingredient_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Recipe" ADD CONSTRAINT "Recipe_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiAccessToken" ADD CONSTRAINT "AiAccessToken_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "AiOAuthGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiAccessToken" ADD CONSTRAINT "AiAccessToken_refreshTokenId_fkey" FOREIGN KEY ("refreshTokenId") REFERENCES "AiRefreshToken"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Consolidated from the unreleased org-ownership migration. Keeping the
-- security and ownership schema transition in one transaction prevents an
-- application from running against only half of the ownership model.

-- Organisation ownership for records that can exist without a division.
-- Ownership is derived only from unambiguous relations. Ambiguous historical
-- rows abort the migration for explicit reconciliation.

ALTER TABLE "Asset" ADD COLUMN "orgId" TEXT;
ALTER TABLE "FinishedGood" ADD COLUMN "orgId" TEXT;
ALTER TABLE "Media" ADD COLUMN "orgId" TEXT;
ALTER TABLE "Product" ADD COLUMN "orgId" TEXT;
ALTER TABLE "StockMovement" ADD COLUMN "orgId" TEXT;
ALTER TABLE "Transaction" ADD COLUMN "orgId" TEXT;

DO $$
DECLARE
  org_count integer;
  sole_org text;
  unresolved integer;
  conflict_ids text;
BEGIN
  IF to_regclass('"_LegacyOrgMapping"') IS NOT NULL THEN
    UPDATE "Asset" t SET "orgId" = m."orgId"
      FROM "_LegacyOrgMapping" m
      WHERE m."tableName" = 'Asset' AND m."recordId" = t."id" AND t."orgId" IS NULL;
    UPDATE "FinishedGood" t SET "orgId" = m."orgId"
      FROM "_LegacyOrgMapping" m
      WHERE m."tableName" = 'FinishedGood' AND m."recordId" = t."id" AND t."orgId" IS NULL;
    UPDATE "Product" t SET "orgId" = m."orgId"
      FROM "_LegacyOrgMapping" m
      WHERE m."tableName" = 'Product' AND m."recordId" = t."id" AND t."orgId" IS NULL;
    UPDATE "StockMovement" t SET "orgId" = m."orgId"
      FROM "_LegacyOrgMapping" m
      WHERE m."tableName" = 'StockMovement' AND m."recordId" = t."id" AND t."orgId" IS NULL;
    UPDATE "Transaction" t SET "orgId" = m."orgId"
      FROM "_LegacyOrgMapping" m
      WHERE m."tableName" = 'Transaction' AND m."recordId" = t."id" AND t."orgId" IS NULL;
    UPDATE "Media" t SET "orgId" = m."orgId"
      FROM "_LegacyOrgMapping" m
      WHERE m."tableName" = 'Media' AND m."recordId" = t."id" AND t."orgId" IS NULL;

    IF EXISTS (
      SELECT 1 FROM "Asset" t JOIN "_LegacyOrgMapping" m
        ON m."tableName" = 'Asset' AND m."recordId" = t."id"
      WHERE t."orgId" IS NOT NULL AND t."orgId" <> m."orgId"
    ) OR EXISTS (
      SELECT 1 FROM "FinishedGood" t JOIN "_LegacyOrgMapping" m
        ON m."tableName" = 'FinishedGood' AND m."recordId" = t."id"
      WHERE t."orgId" IS NOT NULL AND t."orgId" <> m."orgId"
    ) OR EXISTS (
      SELECT 1 FROM "Product" t JOIN "_LegacyOrgMapping" m
        ON m."tableName" = 'Product' AND m."recordId" = t."id"
      WHERE t."orgId" IS NOT NULL AND t."orgId" <> m."orgId"
    ) OR EXISTS (
      SELECT 1 FROM "StockMovement" t JOIN "_LegacyOrgMapping" m
        ON m."tableName" = 'StockMovement' AND m."recordId" = t."id"
      WHERE t."orgId" IS NOT NULL AND t."orgId" <> m."orgId"
    ) OR EXISTS (
      SELECT 1 FROM "Transaction" t JOIN "_LegacyOrgMapping" m
        ON m."tableName" = 'Transaction' AND m."recordId" = t."id"
      WHERE t."orgId" IS NOT NULL AND t."orgId" <> m."orgId"
    ) OR EXISTS (
      SELECT 1 FROM "Media" t JOIN "_LegacyOrgMapping" m
        ON m."tableName" = 'Media' AND m."recordId" = t."id"
      WHERE t."orgId" IS NOT NULL AND t."orgId" <> m."orgId"
    ) THEN
      RAISE EXCEPTION 'Legacy ownership mapping conflicts with existing ownership. Reconcile the mapping table before migrating.';
    END IF;
  END IF;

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
  UPDATE "Asset" a SET "orgId" = ld."orgId"
    FROM "Location" l JOIN "Division" ld ON ld."id" = l."divisionId"
    WHERE a."locationId" = l."id" AND a."orgId" IS NULL;
  UPDATE "Asset" a SET "orgId" = u."orgId"
    FROM "User" u WHERE a."createdById" = u."id" AND a."orgId" IS NULL;

  UPDATE "Media" m SET "orgId" = d."orgId"
    FROM "Division" d WHERE m."divisionId" = d."id" AND m."orgId" IS NULL;
  UPDATE "Media" m SET "orgId" = u."orgId"
    FROM "User" u WHERE m."uploadedById" = u."id" AND m."orgId" IS NULL;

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
  UPDATE "Transaction" t SET "orgId" = c."orgId"
    FROM "Customer" c WHERE t."customerId" = c."id" AND t."orgId" IS NULL;
  UPDATE "Transaction" t SET "orgId" = s."orgId"
    FROM "Supplier" s WHERE t."supplierId" = s."id" AND t."orgId" IS NULL;

  UPDATE "StockMovement" sm SET "orgId" = d."orgId"
    FROM "Division" d WHERE sm."divisionId" = d."id" AND sm."orgId" IS NULL;
  UPDATE "StockMovement" sm SET "orgId" = i."orgId"
    FROM "Ingredient" i WHERE sm."ingredientId" = i."id" AND sm."orgId" IS NULL;
  UPDATE "StockMovement" sm SET "orgId" = fg."orgId"
    FROM "FinishedGood" fg WHERE sm."finishedGoodId" = fg."id" AND fg."orgId" IS NOT NULL AND sm."orgId" IS NULL;
  UPDATE "StockMovement" sm SET "orgId" = u."orgId"
    FROM "User" u WHERE sm."recordedById" = u."id" AND sm."orgId" IS NULL;

  -- Every relation that can expose another organisation's record must agree
  -- with the resolved owner. Diagnostics include the affected primary keys.
  IF EXISTS (
    SELECT 1 FROM "Asset" a
    LEFT JOIN "Division" d ON d."id" = a."divisionId"
    LEFT JOIN "Location" l ON l."id" = a."locationId"
    LEFT JOIN "Division" ld ON ld."id" = l."divisionId"
    LEFT JOIN "User" u ON u."id" = a."createdById"
    WHERE a."orgId" IS NOT NULL AND (
      (d."orgId" IS NOT NULL AND a."orgId" <> d."orgId") OR
      (ld."orgId" IS NOT NULL AND a."orgId" <> ld."orgId") OR
      (u."orgId" IS NOT NULL AND a."orgId" <> u."orgId")
    )
  ) THEN
    SELECT string_agg(DISTINCT a."id", ', ') INTO conflict_ids
      FROM "Asset" a
      LEFT JOIN "Division" d ON d."id" = a."divisionId"
      LEFT JOIN "Location" l ON l."id" = a."locationId"
      LEFT JOIN "Division" ld ON ld."id" = l."divisionId"
      LEFT JOIN "User" u ON u."id" = a."createdById"
      WHERE a."orgId" IS NOT NULL AND (
        (d."orgId" IS NOT NULL AND a."orgId" <> d."orgId") OR
        (ld."orgId" IS NOT NULL AND a."orgId" <> ld."orgId") OR
        (u."orgId" IS NOT NULL AND a."orgId" <> u."orgId")
      );
    RAISE EXCEPTION 'Asset rows cross organisations (division, location or creator): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Media" m
    LEFT JOIN "Division" d ON d."id" = m."divisionId"
    LEFT JOIN "User" u ON u."id" = m."uploadedById"
    WHERE m."orgId" IS NOT NULL AND (
      (d."orgId" IS NOT NULL AND m."orgId" <> d."orgId") OR
      (u."orgId" IS NOT NULL AND m."orgId" <> u."orgId")
    )
  ) THEN
    SELECT string_agg(DISTINCT m."id", ', ') INTO conflict_ids
      FROM "Media" m
      LEFT JOIN "Division" d ON d."id" = m."divisionId"
      LEFT JOIN "User" u ON u."id" = m."uploadedById"
      WHERE m."orgId" IS NOT NULL AND (
        (d."orgId" IS NOT NULL AND m."orgId" <> d."orgId") OR
        (u."orgId" IS NOT NULL AND m."orgId" <> u."orgId")
      );
    RAISE EXCEPTION 'Media rows cross organisations (division or uploader): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Product" p
    LEFT JOIN "Division" d ON d."id" = p."divisionId"
    LEFT JOIN "FinishedGood" fg ON fg."productId" = p."id"
    LEFT JOIN "OrderItem" oi ON oi."productId" = p."id"
    LEFT JOIN "Order" o ON o."id" = oi."orderId"
    LEFT JOIN "Division" od ON od."id" = o."divisionId"
    WHERE p."orgId" IS NOT NULL AND (
      (d."orgId" IS NOT NULL AND p."orgId" <> d."orgId") OR
      (fg."orgId" IS NOT NULL AND p."orgId" <> fg."orgId") OR
      (od."orgId" IS NOT NULL AND p."orgId" <> od."orgId")
    )
  ) THEN
    SELECT string_agg(DISTINCT p."id", ', ') INTO conflict_ids
      FROM "Product" p
      LEFT JOIN "Division" d ON d."id" = p."divisionId"
      LEFT JOIN "FinishedGood" fg ON fg."productId" = p."id"
      LEFT JOIN "OrderItem" oi ON oi."productId" = p."id"
      LEFT JOIN "Order" o ON o."id" = oi."orderId"
      LEFT JOIN "Division" od ON od."id" = o."divisionId"
      WHERE p."orgId" IS NOT NULL AND (
        (d."orgId" IS NOT NULL AND p."orgId" <> d."orgId") OR
        (fg."orgId" IS NOT NULL AND p."orgId" <> fg."orgId") OR
        (od."orgId" IS NOT NULL AND p."orgId" <> od."orgId")
      );
    RAISE EXCEPTION 'Product rows cross organisations (division, finished good or order): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "FinishedGood" fg
    LEFT JOIN "Division" d ON d."id" = fg."divisionId"
    LEFT JOIN "Product" p ON p."id" = fg."productId"
    LEFT JOIN "StockMovement" sm ON sm."finishedGoodId" = fg."id"
    LEFT JOIN "Division" sd ON sd."id" = sm."divisionId"
    WHERE fg."orgId" IS NOT NULL AND (
      (d."orgId" IS NOT NULL AND fg."orgId" <> d."orgId") OR
      (p."orgId" IS NOT NULL AND fg."orgId" <> p."orgId") OR
      (sd."orgId" IS NOT NULL AND fg."orgId" <> sd."orgId")
    )
  ) THEN
    SELECT string_agg(DISTINCT fg."id", ', ') INTO conflict_ids
      FROM "FinishedGood" fg
      LEFT JOIN "Division" d ON d."id" = fg."divisionId"
      LEFT JOIN "Product" p ON p."id" = fg."productId"
      LEFT JOIN "StockMovement" sm ON sm."finishedGoodId" = fg."id"
      LEFT JOIN "Division" sd ON sd."id" = sm."divisionId"
      WHERE fg."orgId" IS NOT NULL AND (
        (d."orgId" IS NOT NULL AND fg."orgId" <> d."orgId") OR
        (p."orgId" IS NOT NULL AND fg."orgId" <> p."orgId") OR
        (sd."orgId" IS NOT NULL AND fg."orgId" <> sd."orgId")
      );
    RAISE EXCEPTION 'Finished-good rows cross organisations (division, product or movement): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "StockMovement" sm
    LEFT JOIN "Division" d ON d."id" = sm."divisionId"
    LEFT JOIN "Ingredient" i ON i."id" = sm."ingredientId"
    LEFT JOIN "FinishedGood" fg ON fg."id" = sm."finishedGoodId"
    LEFT JOIN "User" u ON u."id" = sm."recordedById"
    WHERE sm."orgId" IS NOT NULL AND (
      (d."orgId" IS NOT NULL AND sm."orgId" <> d."orgId") OR
      (i."orgId" IS NOT NULL AND sm."orgId" <> i."orgId") OR
      (fg."orgId" IS NOT NULL AND sm."orgId" <> fg."orgId") OR
      (u."orgId" IS NOT NULL AND sm."orgId" <> u."orgId")
    )
  ) THEN
    SELECT string_agg(DISTINCT sm."id", ', ') INTO conflict_ids
      FROM "StockMovement" sm
      LEFT JOIN "Division" d ON d."id" = sm."divisionId"
      LEFT JOIN "Ingredient" i ON i."id" = sm."ingredientId"
      LEFT JOIN "FinishedGood" fg ON fg."id" = sm."finishedGoodId"
      LEFT JOIN "User" u ON u."id" = sm."recordedById"
      WHERE sm."orgId" IS NOT NULL AND (
        (d."orgId" IS NOT NULL AND sm."orgId" <> d."orgId") OR
        (i."orgId" IS NOT NULL AND sm."orgId" <> i."orgId") OR
        (fg."orgId" IS NOT NULL AND sm."orgId" <> fg."orgId") OR
        (u."orgId" IS NOT NULL AND sm."orgId" <> u."orgId")
      );
    RAISE EXCEPTION 'Stock-movement rows cross organisations (division, ingredient, finished good or recorder): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Transaction" t
    LEFT JOIN "Division" d ON d."id" = t."divisionId"
    LEFT JOIN "User" u ON u."id" = t."recordedById"
    LEFT JOIN "Order" o ON o."id" = t."orderId"
    LEFT JOIN "Division" od ON od."id" = o."divisionId"
    LEFT JOIN "Customer" c ON c."id" = t."customerId"
    LEFT JOIN "Supplier" s ON s."id" = t."supplierId"
    WHERE t."orgId" IS NOT NULL AND (
      (d."orgId" IS NOT NULL AND t."orgId" <> d."orgId") OR
      (u."orgId" IS NOT NULL AND t."orgId" <> u."orgId") OR
      (od."orgId" IS NOT NULL AND t."orgId" <> od."orgId") OR
      (c."orgId" IS NOT NULL AND t."orgId" <> c."orgId") OR
      (s."orgId" IS NOT NULL AND t."orgId" <> s."orgId")
    )
  ) THEN
    SELECT string_agg(DISTINCT t."id", ', ') INTO conflict_ids
      FROM "Transaction" t
      LEFT JOIN "Division" d ON d."id" = t."divisionId"
      LEFT JOIN "User" u ON u."id" = t."recordedById"
      LEFT JOIN "Order" o ON o."id" = t."orderId"
      LEFT JOIN "Division" od ON od."id" = o."divisionId"
      LEFT JOIN "Customer" c ON c."id" = t."customerId"
      LEFT JOIN "Supplier" s ON s."id" = t."supplierId"
      WHERE t."orgId" IS NOT NULL AND (
        (d."orgId" IS NOT NULL AND t."orgId" <> d."orgId") OR
        (u."orgId" IS NOT NULL AND t."orgId" <> u."orgId") OR
        (od."orgId" IS NOT NULL AND t."orgId" <> od."orgId") OR
        (c."orgId" IS NOT NULL AND t."orgId" <> c."orgId") OR
        (s."orgId" IS NOT NULL AND t."orgId" <> s."orgId")
      );
    RAISE EXCEPTION 'Transaction rows cross organisations (division, recorder, order, customer or supplier): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Order" o
    JOIN "Division" d ON d."id" = o."divisionId"
    JOIN "Customer" c ON c."id" = o."customerId"
    WHERE c."orgId" IS NOT NULL AND d."orgId" <> c."orgId"
  ) THEN
    SELECT string_agg(o."id", ', ') INTO conflict_ids
      FROM "Order" o
      JOIN "Division" d ON d."id" = o."divisionId"
      JOIN "Customer" c ON c."id" = o."customerId"
      WHERE c."orgId" IS NOT NULL AND d."orgId" <> c."orgId";
    RAISE EXCEPTION 'Order rows cross organisations (division and customer): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "ProductionBatch" pb
    JOIN "Division" d ON d."id" = pb."divisionId"
    LEFT JOIN "Recipe" r ON r."id" = pb."recipeId"
    LEFT JOIN "User" u ON u."id" = pb."responsibleUserId"
    LEFT JOIN "BatchIngredient" bi ON bi."batchId" = pb."id"
    LEFT JOIN "Ingredient" i ON i."id" = bi."ingredientId"
    WHERE (r."orgId" IS NOT NULL AND d."orgId" <> r."orgId")
       OR (u."orgId" IS NOT NULL AND d."orgId" <> u."orgId")
       OR (i."orgId" IS NOT NULL AND d."orgId" <> i."orgId")
  ) THEN
    SELECT string_agg(DISTINCT pb."id", ', ') INTO conflict_ids
      FROM "ProductionBatch" pb
      JOIN "Division" d ON d."id" = pb."divisionId"
      LEFT JOIN "Recipe" r ON r."id" = pb."recipeId"
      LEFT JOIN "User" u ON u."id" = pb."responsibleUserId"
      LEFT JOIN "BatchIngredient" bi ON bi."batchId" = pb."id"
      LEFT JOIN "Ingredient" i ON i."id" = bi."ingredientId"
      WHERE (r."orgId" IS NOT NULL AND d."orgId" <> r."orgId")
         OR (u."orgId" IS NOT NULL AND d."orgId" <> u."orgId")
         OR (i."orgId" IS NOT NULL AND d."orgId" <> i."orgId");
    RAISE EXCEPTION 'Production-batch rows cross organisations (division, recipe, responsible user or ingredient): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "OrderItem" oi
    JOIN "Order" o ON o."id" = oi."orderId"
    JOIN "Division" d ON d."id" = o."divisionId"
    LEFT JOIN "Product" p ON p."id" = oi."productId"
    LEFT JOIN "Animal" a ON a."id" = oi."animalId"
    LEFT JOIN "Division" ad ON ad."id" = a."divisionId"
    LEFT JOIN "FishCohort" fc ON fc."id" = oi."cohortId"
    LEFT JOIN "AquacultureCycle" ac ON ac."id" = fc."cycleId"
    LEFT JOIN "AquacultureUnit" au ON au."id" = ac."unitId"
    LEFT JOIN "Division" aud ON aud."id" = au."divisionId"
    WHERE (p."orgId" IS NOT NULL AND d."orgId" <> p."orgId")
       OR (ad."orgId" IS NOT NULL AND d."orgId" <> ad."orgId")
       OR (aud."orgId" IS NOT NULL AND d."orgId" <> aud."orgId")
  ) THEN
    SELECT string_agg(DISTINCT oi."id", ', ') INTO conflict_ids
      FROM "OrderItem" oi
      JOIN "Order" o ON o."id" = oi."orderId"
      JOIN "Division" d ON d."id" = o."divisionId"
      LEFT JOIN "Product" p ON p."id" = oi."productId"
      LEFT JOIN "Animal" a ON a."id" = oi."animalId"
      LEFT JOIN "Division" ad ON ad."id" = a."divisionId"
      LEFT JOIN "FishCohort" fc ON fc."id" = oi."cohortId"
      LEFT JOIN "AquacultureCycle" ac ON ac."id" = fc."cycleId"
      LEFT JOIN "AquacultureUnit" au ON au."id" = ac."unitId"
      LEFT JOIN "Division" aud ON aud."id" = au."divisionId"
      WHERE (p."orgId" IS NOT NULL AND d."orgId" <> p."orgId")
         OR (ad."orgId" IS NOT NULL AND d."orgId" <> ad."orgId")
         OR (aud."orgId" IS NOT NULL AND d."orgId" <> aud."orgId");
    RAISE EXCEPTION 'Order-item rows cross organisations (order, product, animal or cohort): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "DailyReport" dr
    JOIN "Division" d ON d."id" = dr."divisionId"
    LEFT JOIN "User" u ON u."id" = dr."authorId"
    LEFT JOIN "Location" l ON l."id" = dr."locationId"
    LEFT JOIN "Division" ld ON ld."id" = l."divisionId"
    WHERE (u."orgId" IS NOT NULL AND d."orgId" <> u."orgId")
       OR (ld."orgId" IS NOT NULL AND d."orgId" <> ld."orgId")
  ) THEN
    SELECT string_agg(DISTINCT dr."id", ', ') INTO conflict_ids
      FROM "DailyReport" dr
      JOIN "Division" d ON d."id" = dr."divisionId"
      LEFT JOIN "User" u ON u."id" = dr."authorId"
      LEFT JOIN "Location" l ON l."id" = dr."locationId"
      LEFT JOIN "Division" ld ON ld."id" = l."divisionId"
      WHERE (u."orgId" IS NOT NULL AND d."orgId" <> u."orgId")
         OR (ld."orgId" IS NOT NULL AND d."orgId" <> ld."orgId");
    RAISE EXCEPTION 'Daily-report rows cross organisations (division, author or location): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Animal" a
    JOIN "Division" d ON d."id" = a."divisionId"
    JOIN "Location" l ON l."id" = a."locationId"
    JOIN "Division" ld ON ld."id" = l."divisionId"
    WHERE d."orgId" <> ld."orgId"
  ) THEN
    SELECT string_agg(a."id", ', ') INTO conflict_ids
      FROM "Animal" a
      JOIN "Division" d ON d."id" = a."divisionId"
      JOIN "Location" l ON l."id" = a."locationId"
      JOIN "Division" ld ON ld."id" = l."divisionId"
      WHERE d."orgId" <> ld."orgId";
    RAISE EXCEPTION 'Animal rows reference a location in another organisation: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Payment" p
    JOIN "Order" o ON o."id" = p."orderId"
    JOIN "Division" d ON d."id" = o."divisionId"
    JOIN "User" u ON u."id" = p."recordedById"
    WHERE d."orgId" <> u."orgId"
  ) OR EXISTS (
    SELECT 1 FROM "Delivery" p
    JOIN "Order" o ON o."id" = p."orderId"
    JOIN "Division" d ON d."id" = o."divisionId"
    JOIN "User" u ON u."id" = p."recordedById"
    WHERE d."orgId" <> u."orgId"
  ) THEN
    SELECT string_agg(x."id", ', ') INTO conflict_ids
      FROM (
        SELECT p."id" FROM "Payment" p
          JOIN "Order" o ON o."id" = p."orderId"
          JOIN "Division" d ON d."id" = o."divisionId"
          JOIN "User" u ON u."id" = p."recordedById"
          WHERE d."orgId" <> u."orgId"
        UNION
        SELECT p."id" FROM "Delivery" p
          JOIN "Order" o ON o."id" = p."orderId"
          JOIN "Division" d ON d."id" = o."divisionId"
          JOIN "User" u ON u."id" = p."recordedById"
          WHERE d."orgId" <> u."orgId"
      ) x;
    RAISE EXCEPTION 'Payment or delivery rows cross organisations (order and recorder): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Animal" a
    JOIN "Division" d ON d."id" = a."divisionId"
    LEFT JOIN "Animal" dam ON dam."id" = a."damId"
    LEFT JOIN "Division" dd ON dd."id" = dam."divisionId"
    LEFT JOIN "Animal" sire ON sire."id" = a."sireId"
    LEFT JOIN "Division" sd ON sd."id" = sire."divisionId"
    LEFT JOIN "Litter" l ON l."id" = a."litterId"
    LEFT JOIN "Division" ld ON ld."id" = l."divisionId"
    WHERE (dd."orgId" IS NOT NULL AND d."orgId" <> dd."orgId")
       OR (sd."orgId" IS NOT NULL AND d."orgId" <> sd."orgId")
       OR (ld."orgId" IS NOT NULL AND d."orgId" <> ld."orgId")
  ) THEN
    SELECT string_agg(DISTINCT a."id", ', ') INTO conflict_ids
      FROM "Animal" a
      JOIN "Division" d ON d."id" = a."divisionId"
      LEFT JOIN "Animal" dam ON dam."id" = a."damId"
      LEFT JOIN "Division" dd ON dd."id" = dam."divisionId"
      LEFT JOIN "Animal" sire ON sire."id" = a."sireId"
      LEFT JOIN "Division" sd ON sd."id" = sire."divisionId"
      LEFT JOIN "Litter" l ON l."id" = a."litterId"
      LEFT JOIN "Division" ld ON ld."id" = l."divisionId"
      WHERE (dd."orgId" IS NOT NULL AND d."orgId" <> dd."orgId")
         OR (sd."orgId" IS NOT NULL AND d."orgId" <> sd."orgId")
         OR (ld."orgId" IS NOT NULL AND d."orgId" <> ld."orgId");
    RAISE EXCEPTION 'Animal rows cross organisations (dam, sire or litter): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "BreedingEvent" be
    JOIN "Division" d ON d."id" = be."divisionId"
    LEFT JOIN "Animal" dam ON dam."id" = be."damId"
    LEFT JOIN "Division" dd ON dd."id" = dam."divisionId"
    LEFT JOIN "Animal" sire ON sire."id" = be."sireId"
    LEFT JOIN "Division" sd ON sd."id" = sire."divisionId"
    WHERE (dd."orgId" IS NOT NULL AND d."orgId" <> dd."orgId")
       OR (sd."orgId" IS NOT NULL AND d."orgId" <> sd."orgId")
  ) THEN
    SELECT string_agg(DISTINCT be."id", ', ') INTO conflict_ids
      FROM "BreedingEvent" be
      JOIN "Division" d ON d."id" = be."divisionId"
      LEFT JOIN "Animal" dam ON dam."id" = be."damId"
      LEFT JOIN "Division" dd ON dd."id" = dam."divisionId"
      LEFT JOIN "Animal" sire ON sire."id" = be."sireId"
      LEFT JOIN "Division" sd ON sd."id" = sire."divisionId"
      WHERE (dd."orgId" IS NOT NULL AND d."orgId" <> dd."orgId")
         OR (sd."orgId" IS NOT NULL AND d."orgId" <> sd."orgId");
    RAISE EXCEPTION 'Breeding-event rows cross organisations (dam or sire): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Litter" l
    JOIN "Division" d ON d."id" = l."divisionId"
    LEFT JOIN "Animal" dam ON dam."id" = l."damId"
    LEFT JOIN "Division" dd ON dd."id" = dam."divisionId"
    LEFT JOIN "Animal" sire ON sire."id" = l."sireId"
    LEFT JOIN "Division" sd ON sd."id" = sire."divisionId"
    LEFT JOIN "BreedingEvent" be ON be."id" = l."breedingEventId"
    LEFT JOIN "Division" bd ON bd."id" = be."divisionId"
    WHERE (dd."orgId" IS NOT NULL AND d."orgId" <> dd."orgId")
       OR (sd."orgId" IS NOT NULL AND d."orgId" <> sd."orgId")
       OR (bd."orgId" IS NOT NULL AND d."orgId" <> bd."orgId")
  ) THEN
    SELECT string_agg(DISTINCT l."id", ', ') INTO conflict_ids
      FROM "Litter" l
      JOIN "Division" d ON d."id" = l."divisionId"
      LEFT JOIN "Animal" dam ON dam."id" = l."damId"
      LEFT JOIN "Division" dd ON dd."id" = dam."divisionId"
      LEFT JOIN "Animal" sire ON sire."id" = l."sireId"
      LEFT JOIN "Division" sd ON sd."id" = sire."divisionId"
      LEFT JOIN "BreedingEvent" be ON be."id" = l."breedingEventId"
      LEFT JOIN "Division" bd ON bd."id" = be."divisionId"
      WHERE (dd."orgId" IS NOT NULL AND d."orgId" <> dd."orgId")
         OR (sd."orgId" IS NOT NULL AND d."orgId" <> sd."orgId")
         OR (bd."orgId" IS NOT NULL AND d."orgId" <> bd."orgId");
    RAISE EXCEPTION 'Litter rows cross organisations (dam, sire or breeding event): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "AnimalMovement" am
    JOIN "Animal" a ON a."id" = am."animalId"
    JOIN "Division" d ON d."id" = a."divisionId"
    LEFT JOIN "Location" fl ON fl."id" = am."fromLocationId"
    LEFT JOIN "Division" fd ON fd."id" = fl."divisionId"
    LEFT JOIN "Location" tl ON tl."id" = am."toLocationId"
    LEFT JOIN "Division" td ON td."id" = tl."divisionId"
    WHERE (fd."orgId" IS NOT NULL AND d."orgId" <> fd."orgId")
       OR (td."orgId" IS NOT NULL AND d."orgId" <> td."orgId")
  ) THEN
    SELECT string_agg(DISTINCT am."id", ', ') INTO conflict_ids
      FROM "AnimalMovement" am
      JOIN "Animal" a ON a."id" = am."animalId"
      JOIN "Division" d ON d."id" = a."divisionId"
      LEFT JOIN "Location" fl ON fl."id" = am."fromLocationId"
      LEFT JOIN "Division" fd ON fd."id" = fl."divisionId"
      LEFT JOIN "Location" tl ON tl."id" = am."toLocationId"
      LEFT JOIN "Division" td ON td."id" = tl."divisionId"
      WHERE (fd."orgId" IS NOT NULL AND d."orgId" <> fd."orgId")
         OR (td."orgId" IS NOT NULL AND d."orgId" <> td."orgId");
    RAISE EXCEPTION 'Animal-movement rows cross organisations (animal and location): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "HealthEvent" he
    JOIN "Animal" a ON a."id" = he."animalId"
    JOIN "Division" d ON d."id" = a."divisionId"
    LEFT JOIN "User" u ON u."id" = he."recordedById"
    WHERE u."orgId" IS NOT NULL AND d."orgId" <> u."orgId"
  ) THEN
    SELECT string_agg(DISTINCT he."id", ', ') INTO conflict_ids
      FROM "HealthEvent" he
      JOIN "Animal" a ON a."id" = he."animalId"
      JOIN "Division" d ON d."id" = a."divisionId"
      LEFT JOIN "User" u ON u."id" = he."recordedById"
      WHERE u."orgId" IS NOT NULL AND d."orgId" <> u."orgId";
    RAISE EXCEPTION 'Health-event rows cross organisations (animal and recorder): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "DivisionAccess" da
    JOIN "Division" d ON d."id" = da."divisionId"
    JOIN "User" u ON u."id" = da."userId"
    WHERE d."orgId" <> u."orgId"
  ) THEN
    SELECT string_agg(DISTINCT da."id", ', ') INTO conflict_ids
      FROM "DivisionAccess" da
      JOIN "Division" d ON d."id" = da."divisionId"
      JOIN "User" u ON u."id" = da."userId"
      WHERE d."orgId" <> u."orgId";
    RAISE EXCEPTION 'Division-access rows cross organisations (division and user): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Task" t
    JOIN "Division" d ON d."id" = t."divisionId"
    LEFT JOIN "User" u ON u."id" = t."assignedToId"
    WHERE u."orgId" IS NOT NULL AND d."orgId" <> u."orgId"
  ) THEN
    SELECT string_agg(DISTINCT t."id", ', ') INTO conflict_ids
      FROM "Task" t
      JOIN "Division" d ON d."id" = t."divisionId"
      LEFT JOIN "User" u ON u."id" = t."assignedToId"
      WHERE u."orgId" IS NOT NULL AND d."orgId" <> u."orgId";
    RAISE EXCEPTION 'Task rows cross organisations (division and assignee): %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF org_count = 0 THEN
    SELECT
      (SELECT count(*) FROM "Asset") +
      (SELECT count(*) FROM "FinishedGood") +
      (SELECT count(*) FROM "Media") +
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
    UPDATE "Media" SET "orgId" = sole_org WHERE "orgId" IS NULL;
    UPDATE "Product" SET "orgId" = sole_org WHERE "orgId" IS NULL;
    UPDATE "StockMovement" SET "orgId" = sole_org WHERE "orgId" IS NULL;
    UPDATE "Transaction" SET "orgId" = sole_org WHERE "orgId" IS NULL;
  ELSE
    SELECT
      (SELECT count(*) FROM "Asset" WHERE "orgId" IS NULL) +
      (SELECT count(*) FROM "FinishedGood" WHERE "orgId" IS NULL) +
      (SELECT count(*) FROM "Media" WHERE "orgId" IS NULL) +
      (SELECT count(*) FROM "Product" WHERE "orgId" IS NULL) +
      (SELECT count(*) FROM "StockMovement" WHERE "orgId" IS NULL) +
      (SELECT count(*) FROM "Transaction" WHERE "orgId" IS NULL)
    INTO unresolved;
    IF unresolved > 0 THEN
      RAISE EXCEPTION 'Cannot assign existing records to multiple organisations without an explicit mapping (% unresolved rows).', unresolved;
    END IF;
  END IF;
END $$;

-- Organisation ownership is necessary but not sufficient. Division-owned
-- relationships must also agree, and join tables must not bypass either
-- boundary. Null division remains meaningful only where the domain models an
-- organisation-wide resource (for example a division-less asset or a
-- finished-good movement recorded before division allocation).
DO $$
DECLARE
  conflict_ids text;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "FinishedGood" fg
    JOIN "Product" p ON p."id" = fg."productId"
    WHERE fg."orgId" <> p."orgId"
       OR (fg."divisionId" IS NOT NULL AND p."divisionId" IS NOT NULL AND fg."divisionId" <> p."divisionId")
  ) THEN
    SELECT string_agg(DISTINCT fg."id", ', ') INTO conflict_ids
      FROM "FinishedGood" fg
      JOIN "Product" p ON p."id" = fg."productId"
      WHERE fg."orgId" <> p."orgId"
         OR (fg."divisionId" IS NOT NULL AND p."divisionId" IS NOT NULL AND fg."divisionId" <> p."divisionId");
    RAISE EXCEPTION 'FinishedGood rows reference a product in another division or organisation: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "OrderItem" oi
    JOIN "Order" o ON o."id" = oi."orderId"
    JOIN "Division" od ON od."id" = o."divisionId"
    LEFT JOIN "Product" p ON p."id" = oi."productId"
    LEFT JOIN "FinishedGood" fg ON fg."productId" = p."id"
    LEFT JOIN "Animal" a ON a."id" = oi."animalId"
    LEFT JOIN "FishCohort" fc ON fc."id" = oi."cohortId"
    LEFT JOIN "AquacultureCycle" ac ON ac."id" = fc."cycleId"
    LEFT JOIN "AquacultureUnit" au ON au."id" = ac."unitId"
    WHERE (p."orgId" IS NOT NULL AND p."orgId" <> od."orgId")
       OR (p."divisionId" IS NOT NULL AND p."divisionId" <> o."divisionId")
       OR (fg."orgId" IS NOT NULL AND fg."orgId" <> od."orgId")
       OR (fg."divisionId" IS NOT NULL AND fg."divisionId" <> o."divisionId")
       OR (a."divisionId" IS NOT NULL AND a."divisionId" <> o."divisionId")
       OR (au."divisionId" IS NOT NULL AND au."divisionId" <> o."divisionId")
  ) THEN
    SELECT string_agg(DISTINCT oi."id", ', ') INTO conflict_ids
      FROM "OrderItem" oi
      JOIN "Order" o ON o."id" = oi."orderId"
      JOIN "Division" od ON od."id" = o."divisionId"
      LEFT JOIN "Product" p ON p."id" = oi."productId"
      LEFT JOIN "FinishedGood" fg ON fg."productId" = p."id"
      LEFT JOIN "Animal" a ON a."id" = oi."animalId"
      LEFT JOIN "FishCohort" fc ON fc."id" = oi."cohortId"
      LEFT JOIN "AquacultureCycle" ac ON ac."id" = fc."cycleId"
      LEFT JOIN "AquacultureUnit" au ON au."id" = ac."unitId"
      WHERE (p."orgId" IS NOT NULL AND p."orgId" <> od."orgId")
         OR (p."divisionId" IS NOT NULL AND p."divisionId" <> o."divisionId")
         OR (fg."orgId" IS NOT NULL AND fg."orgId" <> od."orgId")
         OR (fg."divisionId" IS NOT NULL AND fg."divisionId" <> o."divisionId")
         OR (a."divisionId" IS NOT NULL AND a."divisionId" <> o."divisionId")
         OR (au."divisionId" IS NOT NULL AND au."divisionId" <> o."divisionId");
    RAISE EXCEPTION 'OrderItem rows reference an animal, product or cohort in another division or organisation: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "StockMovement" sm
    JOIN "FinishedGood" fg ON fg."id" = sm."finishedGoodId"
    WHERE sm."orgId" <> fg."orgId"
       OR (sm."divisionId" IS NOT NULL AND fg."divisionId" IS NOT NULL AND sm."divisionId" <> fg."divisionId")
  ) THEN
    SELECT string_agg(DISTINCT sm."id", ', ') INTO conflict_ids
      FROM "StockMovement" sm
      JOIN "FinishedGood" fg ON fg."id" = sm."finishedGoodId"
      WHERE sm."orgId" <> fg."orgId"
         OR (sm."divisionId" IS NOT NULL AND fg."divisionId" IS NOT NULL AND sm."divisionId" <> fg."divisionId");
    RAISE EXCEPTION 'StockMovement rows reference a finished-good in another division or organisation: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "DailyReport" dr
    JOIN "Division" d ON d."id" = dr."divisionId"
    JOIN "Location" l ON l."id" = dr."locationId"
    JOIN "Division" ld ON ld."id" = l."divisionId"
    WHERE l."divisionId" <> dr."divisionId" OR ld."orgId" <> d."orgId"
  ) THEN
    SELECT string_agg(DISTINCT dr."id", ', ') INTO conflict_ids
      FROM "DailyReport" dr
      JOIN "Division" d ON d."id" = dr."divisionId"
      JOIN "Location" l ON l."id" = dr."locationId"
      JOIN "Division" ld ON ld."id" = l."divisionId"
      WHERE l."divisionId" <> dr."divisionId" OR ld."orgId" <> d."orgId";
    RAISE EXCEPTION 'DailyReport rows reference a location in another division or organisation: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "_DailyReportToMedia" j
    JOIN "DailyReport" dr ON dr."id" = j."A"
    JOIN "Division" d ON d."id" = dr."divisionId"
    JOIN "Media" m ON m."id" = j."B"
    WHERE m."orgId" IS NOT NULL
      AND (m."orgId" <> d."orgId" OR (m."divisionId" IS NOT NULL AND m."divisionId" <> dr."divisionId"))
  ) THEN
    SELECT string_agg(DISTINCT dr."id", ', ') INTO conflict_ids
      FROM "_DailyReportToMedia" j
      JOIN "DailyReport" dr ON dr."id" = j."A"
      JOIN "Division" d ON d."id" = dr."divisionId"
      JOIN "Media" m ON m."id" = j."B"
      WHERE m."orgId" IS NOT NULL
        AND (m."orgId" <> d."orgId" OR (m."divisionId" IS NOT NULL AND m."divisionId" <> dr."divisionId"));
    RAISE EXCEPTION 'DailyReport media joins cross organisations or divisions: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "_MediaToTransaction" j
    JOIN "Media" m ON m."id" = j."A"
    JOIN "Transaction" t ON t."id" = j."B"
    WHERE m."orgId" IS NOT NULL AND t."orgId" IS NOT NULL
      AND (m."orgId" <> t."orgId" OR (t."divisionId" IS NOT NULL AND m."divisionId" IS NOT NULL AND m."divisionId" <> t."divisionId"))
  ) THEN
    SELECT string_agg(DISTINCT t."id", ', ') INTO conflict_ids
      FROM "_MediaToTransaction" j
      JOIN "Media" m ON m."id" = j."A"
      JOIN "Transaction" t ON t."id" = j."B"
      WHERE m."orgId" IS NOT NULL AND t."orgId" IS NOT NULL
        AND (m."orgId" <> t."orgId" OR (t."divisionId" IS NOT NULL AND m."divisionId" IS NOT NULL AND m."divisionId" <> t."divisionId"));
    RAISE EXCEPTION 'Transaction media joins cross organisations or divisions: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "Asset" a
    JOIN "Location" l ON l."id" = a."locationId"
    WHERE a."divisionId" IS NOT NULL AND l."divisionId" <> a."divisionId"
  ) THEN
    SELECT string_agg(DISTINCT a."id", ', ') INTO conflict_ids
      FROM "Asset" a
      JOIN "Location" l ON l."id" = a."locationId"
      WHERE a."divisionId" IS NOT NULL AND l."divisionId" <> a."divisionId";
    RAISE EXCEPTION 'Asset rows reference a location in another division: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "Animal" a
    LEFT JOIN "Location" l ON l."id" = a."locationId"
    LEFT JOIN "Animal" dam ON dam."id" = a."damId"
    LEFT JOIN "Animal" sire ON sire."id" = a."sireId"
    LEFT JOIN "Litter" litter ON litter."id" = a."litterId"
    WHERE (l."id" IS NOT NULL AND l."divisionId" <> a."divisionId")
       OR (dam."id" IS NOT NULL AND dam."divisionId" <> a."divisionId")
       OR (sire."id" IS NOT NULL AND sire."divisionId" <> a."divisionId")
       OR (litter."id" IS NOT NULL AND litter."divisionId" <> a."divisionId")
  ) THEN
    SELECT string_agg(DISTINCT a."id", ', ') INTO conflict_ids
      FROM "Animal" a
      LEFT JOIN "Location" l ON l."id" = a."locationId"
      LEFT JOIN "Animal" dam ON dam."id" = a."damId"
      LEFT JOIN "Animal" sire ON sire."id" = a."sireId"
      LEFT JOIN "Litter" litter ON litter."id" = a."litterId"
      WHERE (l."id" IS NOT NULL AND l."divisionId" <> a."divisionId")
         OR (dam."id" IS NOT NULL AND dam."divisionId" <> a."divisionId")
         OR (sire."id" IS NOT NULL AND sire."divisionId" <> a."divisionId")
         OR (litter."id" IS NOT NULL AND litter."divisionId" <> a."divisionId");
    RAISE EXCEPTION 'Animal rows reference a location, dam, sire or litter in another division: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "AnimalGroup" ag
    JOIN "Location" l ON l."id" = ag."locationId"
    WHERE l."divisionId" <> ag."divisionId"
  ) THEN
    SELECT string_agg(DISTINCT ag."id", ', ') INTO conflict_ids
      FROM "AnimalGroup" ag
      JOIN "Location" l ON l."id" = ag."locationId"
      WHERE l."divisionId" <> ag."divisionId";
    RAISE EXCEPTION 'AnimalGroup rows reference a location in another division: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "AnimalMovement" am
    JOIN "Animal" a ON a."id" = am."animalId"
    LEFT JOIN "Location" fl ON fl."id" = am."fromLocationId"
    LEFT JOIN "Location" tl ON tl."id" = am."toLocationId"
    WHERE (fl."id" IS NOT NULL AND fl."divisionId" <> a."divisionId")
       OR (tl."id" IS NOT NULL AND tl."divisionId" <> a."divisionId")
  ) THEN
    SELECT string_agg(DISTINCT am."id", ', ') INTO conflict_ids
      FROM "AnimalMovement" am
      JOIN "Animal" a ON a."id" = am."animalId"
      LEFT JOIN "Location" fl ON fl."id" = am."fromLocationId"
      LEFT JOIN "Location" tl ON tl."id" = am."toLocationId"
      WHERE (fl."id" IS NOT NULL AND fl."divisionId" <> a."divisionId")
         OR (tl."id" IS NOT NULL AND tl."divisionId" <> a."divisionId");
    RAISE EXCEPTION 'AnimalMovement rows reference a location in another division: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "BreedingEvent" be
    LEFT JOIN "Animal" dam ON dam."id" = be."damId"
    LEFT JOIN "Animal" sire ON sire."id" = be."sireId"
    WHERE (dam."id" IS NOT NULL AND dam."divisionId" <> be."divisionId")
       OR (sire."id" IS NOT NULL AND sire."divisionId" <> be."divisionId")
  ) THEN
    SELECT string_agg(DISTINCT be."id", ', ') INTO conflict_ids
      FROM "BreedingEvent" be
      LEFT JOIN "Animal" dam ON dam."id" = be."damId"
      LEFT JOIN "Animal" sire ON sire."id" = be."sireId"
      WHERE (dam."id" IS NOT NULL AND dam."divisionId" <> be."divisionId")
         OR (sire."id" IS NOT NULL AND sire."divisionId" <> be."divisionId");
    RAISE EXCEPTION 'BreedingEvent rows reference an animal in another division: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "Litter" l
    LEFT JOIN "Animal" dam ON dam."id" = l."damId"
    LEFT JOIN "Animal" sire ON sire."id" = l."sireId"
    LEFT JOIN "BreedingEvent" be ON be."id" = l."breedingEventId"
    WHERE (dam."id" IS NOT NULL AND dam."divisionId" <> l."divisionId")
       OR (sire."id" IS NOT NULL AND sire."divisionId" <> l."divisionId")
       OR (be."id" IS NOT NULL AND be."divisionId" <> l."divisionId")
  ) THEN
    SELECT string_agg(DISTINCT l."id", ', ') INTO conflict_ids
      FROM "Litter" l
      LEFT JOIN "Animal" dam ON dam."id" = l."damId"
      LEFT JOIN "Animal" sire ON sire."id" = l."sireId"
      LEFT JOIN "BreedingEvent" be ON be."id" = l."breedingEventId"
      WHERE (dam."id" IS NOT NULL AND dam."divisionId" <> l."divisionId")
         OR (sire."id" IS NOT NULL AND sire."divisionId" <> l."divisionId")
         OR (be."id" IS NOT NULL AND be."divisionId" <> l."divisionId");
    RAISE EXCEPTION 'Litter rows reference an animal or breeding event in another division: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "AquacultureUnit" u
    JOIN "Location" l ON l."id" = u."locationId"
    WHERE l."divisionId" <> u."divisionId"
  ) THEN
    SELECT string_agg(DISTINCT u."id", ', ') INTO conflict_ids
      FROM "AquacultureUnit" u
      JOIN "Location" l ON l."id" = u."locationId"
      WHERE l."divisionId" <> u."divisionId";
    RAISE EXCEPTION 'AquacultureUnit rows reference a location in another division: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "AquacultureObservation" o
    JOIN "AquacultureUnit" u ON u."id" = o."unitId"
    LEFT JOIN "AquacultureCycle" c ON c."id" = o."cycleId"
    LEFT JOIN "FishCohort" fc ON fc."id" = o."cohortId"
    LEFT JOIN "AquacultureCycle" fcc ON fcc."id" = fc."cycleId"
    LEFT JOIN "AquacultureUnit" fcu ON fcu."id" = fcc."unitId"
    WHERE (c."id" IS NOT NULL AND c."unitId" <> u."id")
       OR (fc."id" IS NOT NULL AND fcu."id" <> u."id")
  ) THEN
    SELECT string_agg(DISTINCT o."id", ', ') INTO conflict_ids
      FROM "AquacultureObservation" o
      JOIN "AquacultureUnit" u ON u."id" = o."unitId"
      LEFT JOIN "AquacultureCycle" c ON c."id" = o."cycleId"
      LEFT JOIN "FishCohort" fc ON fc."id" = o."cohortId"
      LEFT JOIN "AquacultureCycle" fcc ON fcc."id" = fc."cycleId"
      LEFT JOIN "AquacultureUnit" fcu ON fcu."id" = fcc."unitId"
      WHERE (c."id" IS NOT NULL AND c."unitId" <> u."id")
         OR (fc."id" IS NOT NULL AND fcu."id" <> u."id");
    RAISE EXCEPTION 'AquacultureObservation rows reference a cycle or cohort in another division: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "AquacultureIncident" i
    JOIN "AquacultureUnit" u ON u."id" = i."unitId"
    LEFT JOIN "AquacultureCycle" c ON c."id" = i."cycleId"
    WHERE c."id" IS NOT NULL AND c."unitId" <> u."id"
  ) THEN
    SELECT string_agg(DISTINCT i."id", ', ') INTO conflict_ids
      FROM "AquacultureIncident" i
      JOIN "AquacultureUnit" u ON u."id" = i."unitId"
      LEFT JOIN "AquacultureCycle" c ON c."id" = i."cycleId"
      WHERE c."id" IS NOT NULL AND c."unitId" <> u."id";
    RAISE EXCEPTION 'AquacultureIncident rows reference a cycle in another division: %', COALESCE(conflict_ids, '(unknown)');
  END IF;

  IF EXISTS (
    SELECT 1
    FROM "Transaction" t
    JOIN "Order" o ON o."id" = t."orderId"
    WHERE t."divisionId" IS NOT NULL AND t."divisionId" <> o."divisionId"
  ) THEN
    SELECT string_agg(DISTINCT t."id", ', ') INTO conflict_ids
      FROM "Transaction" t
      JOIN "Order" o ON o."id" = t."orderId"
      WHERE t."divisionId" IS NOT NULL AND t."divisionId" <> o."divisionId";
    RAISE EXCEPTION 'Transaction rows reference an order in another division: %', COALESCE(conflict_ids, '(unknown)');
  END IF;
END $$;


ALTER TABLE "Asset" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "FinishedGood" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "Media" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "Product" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "StockMovement" ALTER COLUMN "orgId" SET NOT NULL;
ALTER TABLE "Transaction" ALTER COLUMN "orgId" SET NOT NULL;

CREATE INDEX "Asset_orgId_divisionId_idx" ON "Asset"("orgId", "divisionId");
CREATE INDEX "FinishedGood_orgId_divisionId_idx" ON "FinishedGood"("orgId", "divisionId");
DROP INDEX IF EXISTS "Media_divisionId_idx";
CREATE INDEX "Media_orgId_divisionId_idx" ON "Media"("orgId", "divisionId");
CREATE INDEX "Product_orgId_isActive_idx" ON "Product"("orgId", "isActive");
CREATE INDEX "StockMovement_orgId_occurredAt_idx" ON "StockMovement"("orgId", "occurredAt");
CREATE INDEX "Transaction_orgId_occurredAt_idx" ON "Transaction"("orgId", "occurredAt");

ALTER TABLE "Asset" ADD CONSTRAINT "Asset_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "FinishedGood" ADD CONSTRAINT "FinishedGood_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Media" ADD CONSTRAINT "Media_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Product" ADD CONSTRAINT "Product_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
