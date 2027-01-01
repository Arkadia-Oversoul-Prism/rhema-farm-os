-- Directive D3 item 14: AI-assisted knowledge capture with human verification.
--
-- Additive only. The three tables carry the distinction the directive requires: a run and its
-- suggestions are the model's proposal, and `KnowledgeCapture` exists only because a human
-- confirmed one. `unknownFields` is a column on both suggestion and capture, so an absence with a
-- name travels with the record instead of being reconstructed from a null somebody forgot about.

-- CreateEnum
CREATE TYPE "AICaptureSourceKind" AS ENUM ('TEXT_NOTE', 'PHOTO_OCR', 'DOCUMENT', 'CONVERSATION');

-- CreateEnum
CREATE TYPE "AICaptureOutcome" AS ENUM ('PROPOSED', 'NO_SUGGESTIONS', 'PROVIDER_FAILED', 'PROVIDER_NOT_CONFIGURED');

-- CreateEnum
CREATE TYPE "AICaptureConfidence" AS ENUM ('HIGH', 'MEDIUM', 'LOW', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "AICaptureSuggestionKind" AS ENUM ('FEED_STOCK_NOTE', 'MORTALITY_NOTE', 'HARVEST_NOTE', 'MAINTENANCE_NOTE', 'FINANCE_NOTE', 'OBSERVATION', 'UNCLASSIFIED');

-- CreateEnum
CREATE TYPE "AICaptureReviewState" AS ENUM ('PENDING', 'ACCEPTED', 'EDITED_AND_ACCEPTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "KnowledgeProvenance" AS ENUM ('PRIMARY_HUMAN_RECORDED', 'AI_ASSISTED_HUMAN_CONFIRMED');

-- CreateTable
CREATE TABLE "AICaptureRun" (
    "id" TEXT NOT NULL,
    "divisionId" TEXT NOT NULL,
    "sourceKind" "AICaptureSourceKind" NOT NULL,
    "sourceRef" TEXT,
    "rawText" TEXT NOT NULL,
    "requestedById" TEXT,
    "providerName" TEXT NOT NULL,
    "providerModel" TEXT,
    "providerState" TEXT NOT NULL,
    "outcome" "AICaptureOutcome" NOT NULL,
    "failureReason" TEXT,
    "suggestionCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AICaptureRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AICaptureSuggestion" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "kind" "AICaptureSuggestionKind" NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "evidenceQuote" TEXT NOT NULL,
    "confidence" "AICaptureConfidence" NOT NULL,
    "confidenceBasis" TEXT NOT NULL,
    "fields" JSONB NOT NULL,
    "unknownFields" TEXT[],
    "reviewState" "AICaptureReviewState" NOT NULL DEFAULT 'PENDING',
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "resolution" JSONB,
    "knowledgeCaptureId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AICaptureSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeCapture" (
    "id" TEXT NOT NULL,
    "divisionId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "provenance" "KnowledgeProvenance" NOT NULL,
    "verification" "VerificationStatus" NOT NULL DEFAULT 'VERIFIED',
    "confidence" "AICaptureConfidence" NOT NULL,
    "confidenceBasis" TEXT,
    "evidenceQuote" TEXT,
    "fields" JSONB NOT NULL,
    "unknownFields" TEXT[],
    "subjectType" TEXT,
    "subjectId" TEXT,
    "sourceRunId" TEXT,
    "confirmedById" TEXT,
    "confirmedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "KnowledgeCapture_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AICaptureRun_divisionId_createdAt_idx" ON "AICaptureRun"("divisionId", "createdAt");

-- CreateIndex
CREATE INDEX "AICaptureRun_outcome_idx" ON "AICaptureRun"("outcome");

-- CreateIndex
CREATE UNIQUE INDEX "AICaptureSuggestion_knowledgeCaptureId_key" ON "AICaptureSuggestion"("knowledgeCaptureId");

-- CreateIndex
CREATE INDEX "AICaptureSuggestion_reviewState_idx" ON "AICaptureSuggestion"("reviewState");

-- CreateIndex
CREATE UNIQUE INDEX "AICaptureSuggestion_runId_ordinal_key" ON "AICaptureSuggestion"("runId", "ordinal");

-- CreateIndex
CREATE INDEX "KnowledgeCapture_divisionId_confirmedAt_idx" ON "KnowledgeCapture"("divisionId", "confirmedAt");

-- CreateIndex
CREATE INDEX "KnowledgeCapture_provenance_verification_idx" ON "KnowledgeCapture"("provenance", "verification");

-- CreateIndex
CREATE INDEX "KnowledgeCapture_subjectType_subjectId_idx" ON "KnowledgeCapture"("subjectType", "subjectId");

-- AddForeignKey
ALTER TABLE "AICaptureRun" ADD CONSTRAINT "AICaptureRun_divisionId_fkey" FOREIGN KEY ("divisionId") REFERENCES "Division"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AICaptureRun" ADD CONSTRAINT "AICaptureRun_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AICaptureSuggestion" ADD CONSTRAINT "AICaptureSuggestion_runId_fkey" FOREIGN KEY ("runId") REFERENCES "AICaptureRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AICaptureSuggestion" ADD CONSTRAINT "AICaptureSuggestion_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AICaptureSuggestion" ADD CONSTRAINT "AICaptureSuggestion_knowledgeCaptureId_fkey" FOREIGN KEY ("knowledgeCaptureId") REFERENCES "KnowledgeCapture"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeCapture" ADD CONSTRAINT "KnowledgeCapture_divisionId_fkey" FOREIGN KEY ("divisionId") REFERENCES "Division"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeCapture" ADD CONSTRAINT "KnowledgeCapture_confirmedById_fkey" FOREIGN KEY ("confirmedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
