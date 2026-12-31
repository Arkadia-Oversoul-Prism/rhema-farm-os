import type { AnimalCertificate } from "@prisma/client";
import { prisma } from "../db";
import { ApiError, NotFoundError } from "../errors";
import { withAudit } from "../audit";
import { assertDivisionAccess } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { parseDate } from "../http";
import { requireFound } from "./common";
import {
  CanineRuleError,
  assertDecidable,
  assertDecisionReason,
  assertDocumentedClaim,
  assertExpiryAfterIssue,
  assertIssuedNotInFuture,
  assertNotExpired,
  assertSeparateVerifier,
  certificateInput,
  decisionInput,
  deriveState,
  type CertificateEvidence,
  type CertificateKind,
  type CertificateState
} from "../canine-validation";

/** A claim is not a confirmation, so every read model reports the two separately. */
type CertificateRow = AnimalCertificate;

export type CertificateView = {
  id: string;
  animalId: string;
  kind: CertificateKind;
  issuer: string;
  reference: string | null;
  issuedAt: string;
  expiresAt: string | null;
  evidence: CertificateEvidence;
  status: string;
  /** The stored decision plus the clock, so "current" is never assumed. */
  state: CertificateState;
  current: boolean;
  verifiedById: string | null;
  verifiedAt: string | null;
  rejectionReason: string | null;
  recordedById: string;
};

export type PedigreeClaim =
  | { state: "UNKNOWN"; reason: "NO_CERTIFICATE_RECORDED" }
  | {
      state: "VERIFIED" | "EXPIRED" | "PENDING" | "REJECTED";
      certificateId: string;
      issuer: string;
      reference: string | null;
      issuedAt: string;
      expiresAt: string | null;
    };

export type CanineProfile = {
  animal: {
    id: string;
    tag: string;
    name: string | null;
    species: string;
    sex: string;
    dateOfBirth: string | null;
    division: { id: string; name: string; code: string };
  };
  /** Absence of a pedigree claim is `UNKNOWN`, never "not pedigreed". */
  pedigree: PedigreeClaim;
  registration: PedigreeClaim;
  health: { verified: number; expired: number; pending: number };
  training: { verified: string[]; pending: number };
  /**
   * Recorded parentage is not the same as confirmed lineage: an animal with no sire row
   * has unknown lineage, not no sire.
   */
  lineage: { sire: "RECORDED" | "UNKNOWN"; dam: "RECORDED" | "UNKNOWN" };
  provenance: { verifiedClaims: number; pendingClaims: number; rejectedClaims: number; unknownClaims: number };
};

function view(row: CertificateRow, now: Date): CertificateView {
  const state = deriveState(row.status, row.expiresAt, now);
  return {
    id: row.id,
    animalId: row.animalId,
    kind: row.kind,
    issuer: row.issuer,
    reference: row.reference,
    issuedAt: row.issuedAt.toISOString(),
    expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
    evidence: row.evidence,
    status: row.status,
    state,
    current: state === "VERIFIED",
    verifiedById: row.verifiedById,
    verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
    rejectionReason: row.rejectionReason,
    recordedById: row.recordedById
  };
}

/**
 * The animal is reached through its division, so an animal in another organisation is
 * concealed as absent rather than refused as forbidden.
 */
async function loadAnimal(actor: Actor, animalId: string, level: "READ" | "WRITE") {
  const animal = await prisma.animal.findUnique({
    where: { id: animalId },
    include: { division: { select: { id: true, name: true, code: true } } }
  });
  if (!animal) throw new NotFoundError("Animal not found.");
  await assertDivisionAccess(actor, animal.divisionId, level);
  return animal;
}

function rethrowRule(error: unknown): never {
  if (error instanceof CanineRuleError) throw new ApiError(400, error.message);
  throw error;
}

export async function recordCertificate(actor: Actor, animalId: string, input: unknown) {
  if (!hasCapability(actor, "ops:write")) throw new ApiError(403, "You are not allowed to record certificates.");
  const data = certificateInput.parse(input);
  const animal = await loadAnimal(actor, animalId, "WRITE");

  const now = new Date();
  const issuedAt = parseDate(data.issuedAt, "issuedAt");
  const expiresAt = data.expiresAt ? parseDate(data.expiresAt, "expiresAt") : null;
  const evidence = data.evidence ?? "NONE";
  const reference = data.reference && data.reference.trim() !== "" ? data.reference.trim() : null;

  try {
    assertIssuedNotInFuture(issuedAt, now);
    assertExpiryAfterIssue(issuedAt, expiresAt);
    // Recording an unreferenced registry claim is allowed: it is a claim held on file and
    // reported as PENDING. What is refused is *verifying* one, below.
    if (evidence === "DOCUMENT") assertDocumentedClaim(data.kind, evidence, reference);
  } catch (error) {
    rethrowRule(error);
  }

  const duplicate = reference
    ? await prisma.animalCertificate.findFirst({
        where: { animalId: animal.id, kind: data.kind, issuer: data.issuer, reference }
      })
    : null;
  if (duplicate) {
    throw new ApiError(409, "This certificate is already on file for this animal.");
  }

  return withAudit(
    async (tx) =>
      tx.animalCertificate.create({
        data: {
          animalId: animal.id,
          kind: data.kind,
          issuer: data.issuer,
          reference,
          issuedAt,
          expiresAt,
          evidence,
          notes: data.notes ?? null,
          recordedById: actor.id
        },
      }),
    (row) => ({
      actorId: actor.id,
      action: "animal.certificate.record",
      entityType: "AnimalCertificate",
      entityId: row.id,
      divisionId: animal.divisionId,
      context: { animalId: animal.id, kind: row.kind, issuer: row.issuer, reference: row.reference, evidence }
    })
  ).then((row) => view(row, now));
}

export async function decideCertificate(
  actor: Actor,
  animalId: string,
  certificateId: string,
  input: unknown
) {
  if (!hasCapability(actor, "asset:verify")) {
    throw new ApiError(403, "Only management can verify a certificate.");
  }
  const data = decisionInput.parse(input);
  const animal = await loadAnimal(actor, animalId, "WRITE");

  const certificate = requireFound(
    await prisma.animalCertificate.findFirst({
      where: { id: certificateId, animalId: animal.id },
    }),
    "Certificate not found."
  );

  const now = new Date();
  try {
    assertDecidable(certificate.status);
    assertSeparateVerifier(certificate.recordedById, actor.id);
    assertDecisionReason(data.decision, data.reason);
    if (data.decision === "VERIFY") {
      assertNotExpired(certificate.expiresAt, now);
      assertDocumentedClaim(certificate.kind, certificate.evidence, certificate.reference);
    }
  } catch (error) {
    rethrowRule(error);
  }

  const verified = data.decision === "VERIFY";
  const context = {
    animalId: animal.id,
    kind: certificate.kind,
    issuer: certificate.issuer,
    reference: certificate.reference,
    recordedById: certificate.recordedById,
    reason: data.reason ?? null
  };

  // Two literal actions rather than one computed one: the audit inventory is derived by
  // scanning this layer for every literal audit action, so a computed action would hide
  // both events from it.
  return withAudit(
    async (tx) =>
      tx.animalCertificate.update({
        where: { id: certificate.id },
        data: verified
          ? { status: "VERIFIED", verifiedById: actor.id, verifiedAt: now, rejectionReason: null }
          : { status: "REJECTED", verifiedById: actor.id, verifiedAt: now, rejectionReason: data.reason ?? null }
      }),
    (row) =>
      verified
        ? {
            actorId: actor.id,
            action: "animal.certificate.verify",
            entityType: "AnimalCertificate",
            entityId: row.id,
            divisionId: animal.divisionId,
            context
          }
        : {
            actorId: actor.id,
            action: "animal.certificate.reject",
            entityType: "AnimalCertificate",
            entityId: row.id,
            divisionId: animal.divisionId,
            context
          }
  ).then((row) => view(row, now));
}

export async function listCertificates(actor: Actor, animalId: string, kind?: string) {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to read certificates.");
  const animal = await loadAnimal(actor, animalId, "READ");
  const rows = await prisma.animalCertificate.findMany({
    where: { animalId: animal.id, ...(kind ? { kind: kind as CertificateKind } : {}) },
    orderBy: [{ issuedAt: "desc" }, { createdAt: "desc" }]
  });
  const now = new Date();
  return rows.map((row) => view(row, now));
}

function claim(rows: CertificateRow[], kinds: CertificateKind[], now: Date): PedigreeClaim {
  const candidates = rows.filter((row) => kinds.includes(row.kind));
  if (candidates.length === 0) return { state: "UNKNOWN", reason: "NO_CERTIFICATE_RECORDED" };

  // A current verification wins; otherwise the most recently issued claim is the one the
  // reader is shown, with its own state. A rejected claim never shadows a pending one.
  const ranked = [...candidates].sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime());
  const current = ranked.find((row) => deriveState(row.status, row.expiresAt, now) === "VERIFIED");
  const chosen = current ?? ranked.find((row) => row.status === "PENDING") ?? ranked[0];
  return {
    state: deriveState(chosen.status, chosen.expiresAt, now),
    certificateId: chosen.id,
    issuer: chosen.issuer,
    reference: chosen.reference,
    issuedAt: chosen.issuedAt.toISOString(),
    expiresAt: chosen.expiresAt ? chosen.expiresAt.toISOString() : null
  };
}

/**
 * What a handler, a buyer or an inspector needs to know about one dog, with every absent
 * claim reported as `UNKNOWN`. This is the read model the directive's "unknown is not
 * zero" rule is implemented in: it never answers `false` to a question nobody has asked.
 */
export async function canineProfile(actor: Actor, animalId: string): Promise<CanineProfile> {
  if (!hasCapability(actor, "ops:read")) throw new ApiError(403, "You are not allowed to read this animal.");
  const animal = await loadAnimal(actor, animalId, "READ");
  const rows = await prisma.animalCertificate.findMany({
    where: { animalId: animal.id },
    orderBy: { issuedAt: "desc" }
  });
  const now = new Date();

  const states = rows.map((row) => deriveState(row.status, row.expiresAt, now));
  return {
    animal: {
      id: animal.id,
      tag: animal.tag,
      name: animal.name,
      species: animal.species,
      sex: animal.sex,
      dateOfBirth: animal.dateOfBirth ? animal.dateOfBirth.toISOString() : null,
      division: animal.division
    },
    pedigree: claim(rows, ["PEDIGREE"], now),
    registration: claim(rows, ["REGISTRATION"], now),
    health: {
      verified: rows.filter((row, index) => row.kind === "HEALTH" && states[index] === "VERIFIED").length,
      expired: rows.filter((row, index) => row.kind === "HEALTH" && states[index] === "EXPIRED").length,
      pending: rows.filter((row) => row.kind === "HEALTH" && row.status === "PENDING").length
    },
    training: {
      verified: rows
        .filter((row, index) => row.kind === "TRAINING" && states[index] === "VERIFIED")
        .map((row) => (row.reference ? `${row.issuer}: ${row.reference}` : row.issuer)),
      pending: rows.filter((row) => row.kind === "TRAINING" && row.status === "PENDING").length
    },
    lineage: {
      sire: animal.sireId ? "RECORDED" : "UNKNOWN",
      dam: animal.damId ? "RECORDED" : "UNKNOWN"
    },
    provenance: {
      verifiedClaims: states.filter((state) => state === "VERIFIED").length,
      pendingClaims: states.filter((state) => state === "PENDING").length,
      rejectedClaims: states.filter((state) => state === "REJECTED").length,
      unknownClaims: rows.filter((row) => row.evidence === "NONE").length
    }
  };
}
