-- Canine operational records (directive domain 5). Additive only: three enums and one new
-- table. Nothing is dropped, retyped or back-filled, so existing rows keep their meaning.
--
-- A certificate is a claim, not a confirmation. `status` starts at `PENDING` and only the
-- verification act moves it, so a pedigree cannot become "verified" by being recorded.
--
-- No column here is derived: `expiresAt` is the issuer's own expiry, and whether a
-- certificate is *currently* expired is computed at read time. Storing a derived expiry
-- flag would make it wrong the moment the clock moved past a row nobody updated.

-- CreateEnum
CREATE TYPE "CertificateKind" AS ENUM ('PEDIGREE', 'REGISTRATION', 'HEALTH', 'VACCINATION', 'TRAINING');

-- CreateEnum
CREATE TYPE "CertificateEvidence" AS ENUM ('NONE', 'DOCUMENT', 'PHOTOGRAPH');

-- CreateEnum
CREATE TYPE "CertificateStatus" AS ENUM ('PENDING', 'VERIFIED', 'REJECTED');

-- CreateTable
CREATE TABLE "AnimalCertificate" (
    "id" TEXT NOT NULL,
    "animalId" TEXT NOT NULL,
    "kind" "CertificateKind" NOT NULL,
    "issuer" TEXT NOT NULL,
    "reference" TEXT,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "evidence" "CertificateEvidence" NOT NULL DEFAULT 'NONE',
    "status" "CertificateStatus" NOT NULL DEFAULT 'PENDING',
    "notes" TEXT,
    "verifiedById" TEXT,
    "verifiedAt" TIMESTAMP(3),
    "rejectionReason" TEXT,
    "recordedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AnimalCertificate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AnimalCertificate_animalId_kind_idx" ON "AnimalCertificate"("animalId", "kind");

-- CreateIndex
CREATE INDEX "AnimalCertificate_animalId_status_idx" ON "AnimalCertificate"("animalId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AnimalCertificate_animalId_kind_issuer_reference_key" ON "AnimalCertificate"("animalId", "kind", "issuer", "reference");

-- AddForeignKey
ALTER TABLE "AnimalCertificate" ADD CONSTRAINT "AnimalCertificate_animalId_fkey" FOREIGN KEY ("animalId") REFERENCES "Animal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
