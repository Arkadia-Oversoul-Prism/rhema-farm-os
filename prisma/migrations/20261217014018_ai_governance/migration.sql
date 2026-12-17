-- CreateEnum
CREATE TYPE "AiOperationStatus" AS ENUM ('PENDING', 'CONFIRMED', 'COMMITTED', 'CANCELLED', 'EXPIRED', 'FAILED');

-- CreateEnum
CREATE TYPE "AiImportStatus" AS ENUM ('STAGED', 'INSPECTED', 'PREPARED', 'COMMITTED', 'FAILED', 'CANCELLED');

-- AlterTable
ALTER TABLE "AuditEvent" ADD COLUMN     "requestId" TEXT,
ADD COLUMN     "source" TEXT;

-- CreateTable
CREATE TABLE "AiAuthorization" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY['ai:data:read']::TEXT[],
    "note" TEXT,
    "grantedById" TEXT,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "revokedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiAuthorization_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiClient" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "redirectUris" TEXT[],
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiClient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiOAuthGrant" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "scopes" TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokedById" TEXT,

    CONSTRAINT "AiOAuthGrant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiRefreshToken" (
    "id" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "rotatedToId" TEXT,

    CONSTRAINT "AiRefreshToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiAuthorizationCode" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "grantId" TEXT NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "scopes" TEXT[],
    "codeChallenge" TEXT NOT NULL,
    "codeChallengeMethod" TEXT NOT NULL DEFAULT 'S256',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiAuthorizationCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiPendingOperation" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "clientId" TEXT,
    "grantId" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'bulk',
    "summary" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "preview" JSONB NOT NULL,
    "previewHash" TEXT NOT NULL,
    "status" "AiOperationStatus" NOT NULL DEFAULT 'PENDING',
    "requestId" TEXT NOT NULL,
    "idempotencyKey" TEXT,
    "importBatchId" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "confirmedAt" TIMESTAMP(3),
    "confirmedById" TEXT,
    "confirmationExpiresAt" TIMESTAMP(3),
    "committedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiPendingOperation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiImportBatch" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "divisionId" TEXT,
    "status" "AiImportStatus" NOT NULL DEFAULT 'STAGED',
    "entityName" TEXT NOT NULL,
    "originalFilename" TEXT NOT NULL,
    "storageKey" TEXT NOT NULL,
    "fileHash" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "sheetName" TEXT,
    "mapping" JSONB,
    "counts" JSONB,
    "idempotencyKey" TEXT NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "committedAt" TIMESTAMP(3),

    CONSTRAINT "AiImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiImportRow" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "sheetName" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "raw" JSONB NOT NULL,
    "normalized" JSONB,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "entityType" TEXT,
    "entityId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiImportRow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AiAuthorization_userId_key" ON "AiAuthorization"("userId");

-- CreateIndex
CREATE INDEX "AiAuthorization_orgId_revokedAt_idx" ON "AiAuthorization"("orgId", "revokedAt");

-- CreateIndex
CREATE INDEX "AiOAuthGrant_orgId_revokedAt_idx" ON "AiOAuthGrant"("orgId", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "AiOAuthGrant_userId_clientId_key" ON "AiOAuthGrant"("userId", "clientId");

-- CreateIndex
CREATE UNIQUE INDEX "AiRefreshToken_tokenHash_key" ON "AiRefreshToken"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "AiAuthorizationCode_codeHash_key" ON "AiAuthorizationCode"("codeHash");

-- CreateIndex
CREATE UNIQUE INDEX "AiPendingOperation_idempotencyKey_key" ON "AiPendingOperation"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "AiPendingOperation_importBatchId_key" ON "AiPendingOperation"("importBatchId");

-- CreateIndex
CREATE INDEX "AiPendingOperation_userId_status_idx" ON "AiPendingOperation"("userId", "status");

-- CreateIndex
CREATE INDEX "AiPendingOperation_orgId_status_idx" ON "AiPendingOperation"("orgId", "status");

-- CreateIndex
CREATE INDEX "AiPendingOperation_expiresAt_idx" ON "AiPendingOperation"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "AiImportBatch_idempotencyKey_key" ON "AiImportBatch"("idempotencyKey");

-- CreateIndex
CREATE INDEX "AiImportBatch_userId_createdAt_idx" ON "AiImportBatch"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AiImportBatch_orgId_status_idx" ON "AiImportBatch"("orgId", "status");

-- CreateIndex
CREATE INDEX "AiImportRow_batchId_status_idx" ON "AiImportRow"("batchId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AiImportRow_batchId_sheetName_rowNumber_key" ON "AiImportRow"("batchId", "sheetName", "rowNumber");

-- CreateIndex
CREATE INDEX "AuditEvent_requestId_idx" ON "AuditEvent"("requestId");

-- CreateIndex
CREATE INDEX "AuditEvent_source_createdAt_idx" ON "AuditEvent"("source", "createdAt");

-- AddForeignKey
ALTER TABLE "AiAuthorization" ADD CONSTRAINT "AiAuthorization_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiAuthorization" ADD CONSTRAINT "AiAuthorization_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiOAuthGrant" ADD CONSTRAINT "AiOAuthGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiOAuthGrant" ADD CONSTRAINT "AiOAuthGrant_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "AiClient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiOAuthGrant" ADD CONSTRAINT "AiOAuthGrant_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiRefreshToken" ADD CONSTRAINT "AiRefreshToken_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "AiOAuthGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiAuthorizationCode" ADD CONSTRAINT "AiAuthorizationCode_grantId_fkey" FOREIGN KEY ("grantId") REFERENCES "AiOAuthGrant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiPendingOperation" ADD CONSTRAINT "AiPendingOperation_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiPendingOperation" ADD CONSTRAINT "AiPendingOperation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiPendingOperation" ADD CONSTRAINT "AiPendingOperation_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "AiClient"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiPendingOperation" ADD CONSTRAINT "AiPendingOperation_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "AiImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiImportBatch" ADD CONSTRAINT "AiImportBatch_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organisation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiImportBatch" ADD CONSTRAINT "AiImportBatch_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiImportBatch" ADD CONSTRAINT "AiImportBatch_divisionId_fkey" FOREIGN KEY ("divisionId") REFERENCES "Division"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiImportRow" ADD CONSTRAINT "AiImportRow_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "AiImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
