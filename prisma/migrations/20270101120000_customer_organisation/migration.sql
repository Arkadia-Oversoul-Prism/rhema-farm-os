-- A customer belongs to an organisation (directive section D, Farm OS domain 1:
-- "farm organisation"). Before this migration `Customer` carried neither
-- `orgId` nor `divisionId`, so a customer row was not tenant-scoped at all: the
-- customer register listed every organisation's names, phone numbers, email
-- addresses and notes, and an order could be attached to another
-- organisation's customer by id alone.
--
-- Additive and non-destructive. The column is nullable because a pre-existing
-- row may be underivable: it can have no order and no transaction, and then no
-- evidence names its organisation. Such a row stays NULL and is returned by no
-- read path - "unknown is not zero", and it is certainly not "the first
-- organisation". Nothing is dropped, retyped or overwritten.

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN "orgId" TEXT;

-- Backfill from the evidence a customer already has. The organisation of an
-- order is its division's organisation; a transaction carries one only when its
-- nullable `divisionId` is set. A customer is attributed only when every such
-- piece of evidence agrees on exactly one organisation (`HAVING COUNT(DISTINCT
-- "orgId") = 1`); a customer whose orders span two organisations has no single
-- answer, so it is left unattributed for a human to adjudicate rather than
-- silently assigned to the larger side.
--
-- This statement is executed verbatim by
-- `tests/atomicity/org-isolation.test.ts::the shipped backfill attributes only
-- the customers its evidence agrees on`, so the test measures the SQL that
-- ships rather than a copy of it.
UPDATE "Customer"
SET "orgId" = "evidence"."orgId"
FROM (
    SELECT "customerId", MIN("orgId") AS "orgId"
    FROM (
        SELECT "o"."customerId" AS "customerId", "d"."orgId" AS "orgId"
        FROM "Order" "o"
        JOIN "Division" "d" ON "d"."id" = "o"."divisionId"
        UNION ALL
        SELECT "t"."customerId" AS "customerId", "d"."orgId" AS "orgId"
        FROM "Transaction" "t"
        JOIN "Division" "d" ON "d"."id" = "t"."divisionId"
        WHERE "t"."customerId" IS NOT NULL
    ) AS "evidence_rows"
    WHERE "customerId" IS NOT NULL
    GROUP BY "customerId"
    HAVING COUNT(DISTINCT "orgId") = 1
) AS "evidence"
WHERE "Customer"."id" = "evidence"."customerId"
  AND "Customer"."orgId" IS NULL;

-- CreateIndex
CREATE INDEX "Customer_orgId_idx" ON "Customer"("orgId");

-- AddForeignKey
ALTER TABLE "Customer" ADD CONSTRAINT "Customer_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
