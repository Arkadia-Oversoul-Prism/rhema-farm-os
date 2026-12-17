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
BEGIN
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

  UPDATE "AuditEvent" a SET "orgId" = u."orgId"
    FROM "User" u WHERE a."actorId" = u."id" AND a."orgId" IS NULL;
  IF org_count = 1 THEN
    UPDATE "AuditEvent" SET "orgId" = sole_org WHERE "orgId" IS NULL;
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
