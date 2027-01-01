import type { AICaptureOutcome, KnowledgeProvenance, Prisma } from "@prisma/client";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { recordAudit, withAudit } from "../audit";
import { assertDivisionAccess, visibleDivisionIds } from "../access";
import { hasCapability, type Actor } from "../permissions";
import { requireFound, withSerializable } from "./common";
import { proposeWithProvider, resolveProposalProvider } from "../ai-capture/proposal";
import {
  CaptureRuleError,
  captureRequestInput,
  knowledgeCaptureInput,
  resolveAcceptance,
  suggestionReviewInput,
  type SubjectType
} from "../ai-capture/review";

/**
 * Directive D3 item 14 — AI-assisted knowledge capture with human verification.
 *
 * The service is the only writer. It keeps two facts separate on purpose:
 *
 *   * an `AICaptureRun` and its `AICaptureSuggestion` rows are the model's *proposal*, and no other
 *     table in the product reads them;
 *   * a `KnowledgeCapture` exists only because a human confirmed it, and it records who confirmed
 *     it, what the model said, and which values are still unknown.
 *
 * A run that could not propose — no provider configured, a transport failure, an untrustworthy
 * payload — is still written, because "we tried and it did not happen" is evidence and a gap that
 * nobody records is indistinguishable from a quiet day.
 */

/** The API vocabulary states an act ("ACCEPT"); the row stores the resulting state ("ACCEPTED"). */
const REVIEW_STATE = {
  ACCEPT: "ACCEPTED",
  EDIT_AND_ACCEPT: "EDITED_AND_ACCEPTED"
} as const;

const SUBJECT_MODELS: Record<SubjectType, "location" | "animalGroup" | "aquacultureUnit" | "inventoryItem" | "harvestRecord"> = {
  FACILITY: "location",
  ANIMAL_GROUP: "animalGroup",
  AQUACULTURE_UNIT: "aquacultureUnit",
  INVENTORY_ITEM: "inventoryItem",
  HARVEST_RECORD: "harvestRecord"
};

export type CaptureSuggestionView = {
  id: string;
  ordinal: number;
  kind: string;
  title: string;
  detail: string;
  evidenceQuote: string;
  confidence: string;
  confidenceBasis: string;
  fields: Record<string, unknown>;
  unknownFields: string[];
  reviewState: string;
  reviewedById: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  knowledgeCaptureId: string | null;
};

export type CaptureRunView = {
  id: string;
  divisionId: string;
  division: { id: string; name: string; code: string };
  sourceKind: string;
  sourceRef: string | null;
  rawText: string;
  requestedById: string | null;
  providerName: string;
  providerModel: string | null;
  providerState: string;
  outcome: string;
  failureReason: string | null;
  suggestionCount: number;
  createdAt: string;
  suggestions: CaptureSuggestionView[];
};

export type KnowledgeCaptureView = {
  id: string;
  divisionId: string;
  division: { id: string; name: string; code: string };
  title: string;
  detail: string;
  provenance: string;
  verification: string;
  confidence: string;
  confidenceBasis: string | null;
  evidenceQuote: string | null;
  fields: Record<string, unknown>;
  unknownFields: string[];
  subjectType: string | null;
  subjectId: string | null;
  sourceRunId: string | null;
  confirmedById: string | null;
  confirmedAt: string;
};

const RUN_INCLUDE = {
  division: { select: { id: true, name: true, code: true } },
  suggestions: { orderBy: { ordinal: "asc" } }
} satisfies Prisma.AICaptureRunInclude;

type RunWithRefs = Prisma.AICaptureRunGetPayload<{ include: typeof RUN_INCLUDE }>;

const CAPTURE_INCLUDE = {
  division: { select: { id: true, name: true, code: true } }
} satisfies Prisma.KnowledgeCaptureInclude;

type CaptureWithRefs = Prisma.KnowledgeCaptureGetPayload<{ include: typeof CAPTURE_INCLUDE }>;

function asRecord(value: Prisma.JsonValue | null): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return {};
}

function toSuggestion(row: RunWithRefs["suggestions"][number]): CaptureSuggestionView {
  return {
    id: row.id,
    ordinal: row.ordinal,
    kind: row.kind,
    title: row.title,
    detail: row.detail,
    evidenceQuote: row.evidenceQuote,
    confidence: row.confidence,
    confidenceBasis: row.confidenceBasis,
    fields: asRecord(row.fields),
    unknownFields: row.unknownFields,
    reviewState: row.reviewState,
    reviewedById: row.reviewedById,
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    reviewNote: row.reviewNote,
    knowledgeCaptureId: row.knowledgeCaptureId
  };
}

function toRun(row: RunWithRefs): CaptureRunView {
  return {
    id: row.id,
    divisionId: row.divisionId,
    division: row.division,
    sourceKind: row.sourceKind,
    sourceRef: row.sourceRef,
    rawText: row.rawText,
    requestedById: row.requestedById,
    providerName: row.providerName,
    providerModel: row.providerModel,
    providerState: row.providerState,
    outcome: row.outcome,
    failureReason: row.failureReason,
    suggestionCount: row.suggestionCount,
    createdAt: row.createdAt.toISOString(),
    suggestions: row.suggestions.map(toSuggestion)
  };
}

function toCapture(row: CaptureWithRefs): KnowledgeCaptureView {
  return {
    id: row.id,
    divisionId: row.divisionId,
    division: row.division,
    title: row.title,
    detail: row.detail,
    provenance: row.provenance,
    verification: row.verification,
    confidence: row.confidence,
    confidenceBasis: row.confidenceBasis,
    evidenceQuote: row.evidenceQuote,
    fields: asRecord(row.fields),
    unknownFields: row.unknownFields,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    sourceRunId: row.sourceRunId,
    confirmedById: row.confirmedById,
    confirmedAt: row.confirmedAt.toISOString()
  };
}

function requireOpsRead(actor: Actor): void {
  if (!hasCapability(actor, "ops:read")) {
    throw new ApiError(403, "You are not allowed to read operations data.");
  }
}

function requireOpsWrite(actor: Actor): void {
  if (!hasCapability(actor, "ops:write")) {
    throw new ApiError(403, "You are not allowed to record operations data.");
  }
}

/**
 * `assertDivisionAccess` is org-blind for ADMIN and EXECUTIVE, so every service that crosses a
 * division boundary resolves the actor's organisation itself. Without this an administrator of a
 * different farm could capture into a division whose id they had learned.
 */
async function actorOrgId(actor: Actor): Promise<string> {
  const user = await prisma.user.findUnique({ where: { id: actor.id }, select: { orgId: true } });
  if (!user) throw new ApiError(401, "Sign in is required.");
  return user.orgId;
}

async function assertDivisionInOrg(actor: Actor, divisionId: string): Promise<string> {
  const orgId = await actorOrgId(actor);
  const division = await prisma.division.findFirst({ where: { id: divisionId, orgId }, select: { id: true } });
  if (!division) throw new ApiError(403, "That division is not part of your organisation.");
  return orgId;
}

/**
 * A capture may only be attached to a record in the same division. This is the check that makes
 * the binding meaningful: an attachment to a facility in another division is a cross-tenant read
 * dressed as a note.
 */
async function assertSubjectBinding(
  divisionId: string,
  subjectType: SubjectType | null,
  subjectId: string | null
): Promise<void> {
  if (!subjectType || !subjectId) return;
  const delegate = prisma[SUBJECT_MODELS[subjectType]] as unknown as {
    findUnique: (args: { where: { id: string }; select: { divisionId: true } }) => Promise<{ divisionId: string } | null>;
  };
  const subject = await delegate.findUnique({ where: { id: subjectId }, select: { divisionId: true } });
  if (!subject) {
    throw new ApiError(404, `No ${subjectType.toLowerCase()} exists for the supplied subject.`);
  }
  if (subject.divisionId !== divisionId) {
    throw new ApiError(403, "The subject belongs to another division.");
  }
}

export type CaptureRunFilters = { divisionId?: string; outcome?: string };

/**
 * Asks the configured provider what it can read from a note, and records the answer.
 *
 * The provider call happens outside the transaction: a network round trip inside a database
 * transaction holds locks for as long as a stranger takes to answer.
 */
export async function requestCapture(
  actor: Actor,
  rawInput: unknown,
  env: Record<string, string | undefined> = process.env
): Promise<CaptureRunView> {
  requireOpsWrite(actor);
  const input = captureRequestInput.parse(rawInput);
  await assertDivisionInOrg(actor, input.divisionId);
  await assertDivisionAccess(actor, input.divisionId, "WRITE");

  const resolution = resolveProposalProvider(env);
  const outcome = await proposeWithProvider(env, {
    sourceKind: input.sourceKind,
    sourceRef: input.sourceRef ?? null,
    text: input.text
  });
  const provider = outcome.ok ? outcome.provider : (outcome.provider ?? null);
  const providerState = resolution.state === "CONFIGURED" ? "CONFIGURED" : "NOT_CONFIGURED";

  const created = await withSerializable(async (tx) => {
    const run = await tx.aICaptureRun.create({
      data: {
        divisionId: input.divisionId,
        sourceKind: input.sourceKind,
        sourceRef: input.sourceRef ?? null,
        rawText: input.text,
        requestedById: actor.id,
        providerName: provider?.name ?? "unconfigured",
        providerModel: provider?.model ?? null,
        providerState,
        outcome: outcome.ok
          ? "PROPOSED"
          : outcome.state === "NOT_CONFIGURED"
            ? "PROVIDER_NOT_CONFIGURED"
            : "PROVIDER_FAILED",
        failureReason: outcome.ok ? null : outcome.reason,
        suggestionCount: outcome.ok ? outcome.candidates.length : 0,
        suggestions: outcome.ok
          ? {
              create: outcome.candidates.map((candidate, index) => ({
                ordinal: index + 1,
                kind: candidate.kind,
                title: candidate.title,
                detail: candidate.detail,
                evidenceQuote: candidate.evidenceQuote,
                confidence: candidate.confidence,
                confidenceBasis: candidate.confidenceBasis,
                fields: candidate.fields as Prisma.InputJsonValue,
                unknownFields: candidate.unknownFields
              }))
            }
          : undefined
      },
      include: RUN_INCLUDE
    });
    await recordAudit(
      {
        actorId: actor.id,
        action: "ai_capture.run.request",
        entityType: "AICaptureRun",
        entityId: run.id,
        divisionId: run.divisionId,
        context: {
          outcome: run.outcome,
          suggestionCount: run.suggestionCount,
          provider: run.providerName,
          providerState: run.providerState,
          failureReason: run.failureReason
        }
      },
      tx
    );
    return run;
  });

  return toRun(created);
}

export async function listCaptureRuns(actor: Actor, filters: CaptureRunFilters = {}): Promise<CaptureRunView[]> {
  requireOpsRead(actor);
  const visible = await visibleDivisionIds(actor);
  if (filters.divisionId) {
    await assertDivisionInOrg(actor, filters.divisionId);
    await assertDivisionAccess(actor, filters.divisionId, "READ");
  }

  const rows = await prisma.aICaptureRun.findMany({
    where: {
      division: { orgId: await actorOrgId(actor), ...(visible === null ? {} : { id: { in: visible } }) },
      ...(filters.divisionId ? { divisionId: filters.divisionId } : {}),
      ...(filters.outcome ? { outcome: filters.outcome as AICaptureOutcome } : {})
    },
    include: RUN_INCLUDE,
    orderBy: { createdAt: "desc" },
    take: 100
  });
  return rows.map(toRun);
}

export async function getCaptureRun(actor: Actor, id: string): Promise<CaptureRunView> {
  requireOpsRead(actor);
  const row = requireFound(
    await prisma.aICaptureRun.findUnique({ where: { id }, include: RUN_INCLUDE }),
    "Capture run not found."
  );
  await assertDivisionInOrg(actor, row.divisionId);
  await assertDivisionAccess(actor, row.divisionId, "READ");
  return toRun(row);
}

/**
 * Confirms or rejects one proposal.
 *
 * Only a human decision creates a `KnowledgeCapture`, and it is written in the same transaction as
 * the suggestion's own state change and the audit event, so a confirmed record cannot exist
 * without the decision that produced it.
 */
export type ReviewResult = {
  suggestionId: string;
  decision: string;
  capture: KnowledgeCaptureView | null;
};

export async function reviewSuggestion(actor: Actor, suggestionId: string, rawInput: unknown): Promise<ReviewResult> {
  requireOpsWrite(actor);
  const input = suggestionReviewInput.parse(rawInput);

  const found = requireFound(
    await prisma.aICaptureSuggestion.findUnique({
      where: { id: suggestionId },
      include: { run: { select: { id: true, divisionId: true, providerName: true, providerModel: true } } }
    }),
    "Capture suggestion not found."
  );
  const divisionId = found.run.divisionId;
  await assertDivisionInOrg(actor, divisionId);
  await assertDivisionAccess(actor, divisionId, "WRITE");

  if (found.reviewState !== "PENDING") {
    throw new ApiError(409, `This suggestion was already reviewed (${found.reviewState}).`);
  }

  if (input.decision === "REJECT") {
    if (!input.note || input.note.trim().length < 3) {
      throw new ApiError(400, "A rejection must record why the proposal was not accepted.");
    }
    await withSerializable(async (tx) => {
      await tx.aICaptureSuggestion.update({
        where: { id: suggestionId },
        data: {
          reviewState: "REJECTED",
          reviewedById: actor.id,
          reviewedAt: new Date(),
          reviewNote: input.note
        }
      });
      await recordAudit(
        {
          actorId: actor.id,
          action: "ai_capture.suggestion.reject",
          entityType: "AICaptureSuggestion",
          entityId: suggestionId,
          divisionId,
          context: { runId: found.run.id, note: input.note }
        },
        tx
      );
    });
    return { suggestionId, decision: "REJECT", capture: null };
  }

  const suggestion = {
    fields: asRecord(found.fields) as Record<string, string | number | boolean | null>,
    unknownFields: found.unknownFields,
    confidence: found.confidence,
    confidenceBasis: found.confidenceBasis
  };

  let acceptance;
  try {
    acceptance = resolveAcceptance(suggestion, input);
  } catch (error) {
    if (error instanceof CaptureRuleError) throw new ApiError(error.status, error.message);
    throw error;
  }

  await assertSubjectBinding(divisionId, acceptance.subjectType, acceptance.subjectId);

  const capture = await withSerializable(async (tx) => {
    const created = await tx.knowledgeCapture.create({
      data: {
        divisionId,
        title: found.title,
        detail: found.detail,
        provenance: "AI_ASSISTED_HUMAN_CONFIRMED",
        verification: "VERIFIED",
        confidence: acceptance.confidence,
        confidenceBasis: acceptance.confidenceBasis,
        evidenceQuote: found.evidenceQuote,
        fields: acceptance.fields as Prisma.InputJsonValue,
        unknownFields: acceptance.unknownFields,
        subjectType: acceptance.subjectType,
        subjectId: acceptance.subjectId,
        sourceRunId: found.run.id,
        confirmedById: actor.id
      },
      include: CAPTURE_INCLUDE
    });
    await tx.aICaptureSuggestion.update({
      where: { id: suggestionId },
      data: {
        reviewState: REVIEW_STATE[acceptance.decision],
        reviewedById: actor.id,
        reviewedAt: new Date(),
        reviewNote: input.note ?? null,
        resolution: (input.resolution ?? {}) as Prisma.InputJsonValue,
        knowledgeCaptureId: created.id
      }
    });
    await recordAudit(
      {
        actorId: actor.id,
        action: "ai_capture.suggestion.accept",
        entityType: "KnowledgeCapture",
        entityId: created.id,
        divisionId,
        context: {
          runId: found.run.id,
          suggestionId,
          decision: acceptance.decision,
          provider: found.run.providerName,
          providerModel: found.run.providerModel,
          unknownFields: acceptance.unknownFields,
          resolved: Object.keys(input.fields ?? {}).concat(Object.keys(input.resolution ?? {}))
        }
      },
      tx
    );
    return created;
  });

  return { suggestionId, decision: acceptance.decision, capture: toCapture(capture) };
}

/**
 * A capture a human wrote from their own knowledge. It needs no model at all, which is what makes
 * the AI path optional rather than load-bearing: the same operational record is reachable without
 * a provider, and its provenance says so.
 */
export async function recordKnowledgeCapture(actor: Actor, rawInput: unknown): Promise<KnowledgeCaptureView> {
  requireOpsWrite(actor);
  const input = knowledgeCaptureInput.parse(rawInput);
  await assertDivisionInOrg(actor, input.divisionId);
  await assertDivisionAccess(actor, input.divisionId, "WRITE");
  await assertSubjectBinding(input.divisionId, input.subjectType ?? null, input.subjectId ?? null);

  const fields = (input.fields ?? {}) as Record<string, string | number | boolean | null>;
  const unknown = new Set(input.unknownFields ?? []);
  for (const [name, value] of Object.entries(fields)) {
    if (value === null) unknown.add(name);
  }
  for (const name of unknown) {
    const value = fields[name];
    if (value !== undefined && value !== null) {
      throw new ApiError(400, `Field "${name}" is declared unknown but carries ${JSON.stringify(value)}.`);
    }
    fields[name] = null;
  }
  const unknownFields = [...unknown].sort();

  const created = await withAudit(
    (tx) =>
      tx.knowledgeCapture.create({
        data: {
          divisionId: input.divisionId,
          title: input.title,
          detail: input.detail,
          provenance: "PRIMARY_HUMAN_RECORDED",
          verification: "VERIFIED",
          confidence: input.confidence ?? "HIGH",
          confidenceBasis: input.confidenceBasis ?? "Recorded directly by a named operator.",
          evidenceQuote: input.evidenceRef ?? null,
          fields: fields as Prisma.InputJsonValue,
          unknownFields,
          subjectType: input.subjectType ?? null,
          subjectId: input.subjectId ?? null,
          confirmedById: actor.id
        },
        include: CAPTURE_INCLUDE
      }),
    (capture) => ({
      actorId: actor.id,
      action: "knowledge_capture.record",
      entityType: "KnowledgeCapture",
      entityId: capture.id,
      divisionId: input.divisionId,
      context: { provenance: "PRIMARY_HUMAN_RECORDED", unknownFields }
    })
  );

  return toCapture(created);
}

export type KnowledgeCaptureFilters = { divisionId?: string; provenance?: string; subjectType?: string; subjectId?: string };

export async function listKnowledgeCaptures(
  actor: Actor,
  filters: KnowledgeCaptureFilters = {}
): Promise<KnowledgeCaptureView[]> {
  requireOpsRead(actor);
  const visible = await visibleDivisionIds(actor);
  if (filters.divisionId) {
    await assertDivisionInOrg(actor, filters.divisionId);
    await assertDivisionAccess(actor, filters.divisionId, "READ");
  }

  const rows = await prisma.knowledgeCapture.findMany({
    where: {
      division: { orgId: await actorOrgId(actor), ...(visible === null ? {} : { id: { in: visible } }) },
      ...(filters.divisionId ? { divisionId: filters.divisionId } : {}),
      ...(filters.provenance ? { provenance: filters.provenance as KnowledgeProvenance } : {}),
      ...(filters.subjectType ? { subjectType: filters.subjectType } : {}),
      ...(filters.subjectId ? { subjectId: filters.subjectId } : {})
    },
    include: CAPTURE_INCLUDE,
    orderBy: { confirmedAt: "desc" },
    take: 100
  });
  return rows.map(toCapture);
}

export async function getKnowledgeCapture(actor: Actor, id: string): Promise<KnowledgeCaptureView> {
  requireOpsRead(actor);
  const row = requireFound(
    await prisma.knowledgeCapture.findUnique({ where: { id }, include: CAPTURE_INCLUDE }),
    "Knowledge capture not found."
  );
  await assertDivisionInOrg(actor, row.divisionId);
  await assertDivisionAccess(actor, row.divisionId, "READ");
  return toCapture(row);
}
