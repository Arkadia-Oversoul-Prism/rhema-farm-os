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
