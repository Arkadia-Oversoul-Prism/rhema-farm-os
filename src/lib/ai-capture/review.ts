/**
 * The human-verification half of directive D3 item 14, as arithmetic.
 *
 * Everything here is pure: it decides what a review decision *means* and returns the record that
 * would be written. The database transaction in `src/lib/services/ai-capture.ts` only carries out
 * that decision, so the rules can be exercised without a database and the persistence layer cannot
 * quietly invent a different outcome.
 *
 * The rule that matters is the reason `ACCEPT` is not enough on its own. A proposal that admits it
 * could not read a value cannot be accepted unchanged, because accepting it unchanged is how an
 * unknown disappears: the record would carry the suggestion's fields and the absence would be
 * recorded nowhere. The human must either supply the value or acknowledge the unknown explicitly,
 * and an acknowledged unknown is stored as `null` and named in `unknownFields` — never as `0`.
 */
import { z } from "zod";
import {
  CONFIDENCE_BANDS,
  type CaptureFields,
  type ConfidenceBand,
  type FieldValue,
  type ProposalCandidate
} from "./proposal";

export const REVIEW_DECISIONS = ["ACCEPT", "EDIT_AND_ACCEPT", "REJECT"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

/**
 * The operational entities a verified capture may be attached to. The list is closed on purpose:
 * a free-form `subjectType` would let a caller assert a binding nobody can resolve.
 */
export const SUBJECT_TYPES = [
  "FACILITY",
  "ANIMAL_GROUP",
  "AQUACULTURE_UNIT",
  "INVENTORY_ITEM",
  "HARVEST_RECORD"
] as const;
export type SubjectType = (typeof SUBJECT_TYPES)[number];

export class CaptureRuleError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.name = "CaptureRuleError";
    this.status = status;
  }
}

const fieldValue = z.union([z.string().max(1000), z.number().finite(), z.boolean(), z.null()]);

const resolutionEntry = z.union([
  z.object({ kind: z.literal("SUPPLIED"), value: z.union([z.string().max(1000), z.number().finite(), z.boolean()]) }).strict(),
  z.object({ kind: z.literal("UNKNOWN"), note: z.string().trim().max(280).optional() }).strict()
]);

/**
 * `strict()` everywhere: the promoted record's provenance, verification, confirmer and timestamps
 * are server-owned. A caller that supplies them is rejected rather than quietly ignored, so a
 * client cannot create a record that claims to be confirmed by somebody else.
 */
export const captureRequestInput = z
  .object({
    divisionId: z.string().min(1),
    sourceKind: z.enum(["TEXT_NOTE", "PHOTO_OCR", "DOCUMENT", "CONVERSATION"]),
    sourceRef: z.string().trim().max(200).optional(),
    text: z.string().trim().min(1).max(20000)
  })
  .strict();

export const suggestionReviewInput = z
  .object({
    decision: z.enum(REVIEW_DECISIONS),
    note: z.string().trim().max(400).optional(),
    fields: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/), fieldValue).optional(),
    resolution: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/), resolutionEntry).optional(),
    confidence: z.enum(CONFIDENCE_BANDS).optional(),
    subjectType: z.enum(SUBJECT_TYPES).optional(),
    subjectId: z.string().trim().min(1).max(60).optional()
  })
  .strict();

export const knowledgeCaptureInput = z
  .object({
    divisionId: z.string().min(1),
    title: z.string().trim().min(1).max(200),
    detail: z.string().trim().min(1).max(4000),
    fields: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/), fieldValue).optional(),
    unknownFields: z.array(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/)).max(20).optional(),
    confidence: z.enum(CONFIDENCE_BANDS).optional(),
    confidenceBasis: z.string().trim().max(400).optional(),
    evidenceRef: z.string().trim().max(400).optional(),
    subjectType: z.enum(SUBJECT_TYPES).optional(),
    subjectId: z.string().trim().min(1).max(60).optional()
  })
  .strict();

export type SuggestionReviewInput = z.infer<typeof suggestionReviewInput>;
export type KnowledgeCaptureInput = z.infer<typeof knowledgeCaptureInput>;

export type Acceptance = {
  decision: Exclude<ReviewDecision, "REJECT">;
  fields: CaptureFields;
  unknownFields: string[];
  confidence: ConfidenceBand;
  confidenceBasis: string;
  subjectType: SubjectType | null;
  subjectId: string | null;
};

function assertValueMeansWhatItSays(fields: CaptureFields, unknownFields: string[]): void {
  for (const name of unknownFields) {
    const value = fields[name];
    if (value !== undefined && value !== null) {
      throw new CaptureRuleError(
        `Field "${name}" is recorded as unknown but carries ${JSON.stringify(value)}; ` +
          "an unrecorded value must stay empty rather than become a number."
      );
    }
  }
}

/**
 * Decides what confirming a suggestion writes. Throws `CaptureRuleError` when the review does not
 * say what the reviewer meant, rather than filling the gap with a default.
 */
export function resolveAcceptance(
  suggestion: Pick<
    ProposalCandidate,
    "fields" | "unknownFields" | "confidence" | "confidenceBasis"
  >,
  input: Pick<SuggestionReviewInput, "decision" | "fields" | "resolution" | "confidence" | "subjectType" | "subjectId" | "note">
): Acceptance {
  const patch = input.fields ?? {};
  const resolution = input.resolution ?? {};

  if ((input.subjectType === undefined) !== (input.subjectId === undefined)) {
    throw new CaptureRuleError("A capture is bound to a subject only when both subjectType and subjectId are supplied.");
  }

  if (input.decision === "ACCEPT") {
    if (Object.keys(patch).length > 0 || Object.keys(resolution).length > 0) {
      throw new CaptureRuleError(
        "An ACCEPT decision confirms the proposal unchanged; use EDIT_AND_ACCEPT to supply or resolve any value."
      );
    }
    if (suggestion.unknownFields.length > 0) {
      throw new CaptureRuleError(
        `This proposal records ${suggestion.unknownFields.join(", ")} as unknown. ` +
          "Confirming it unchanged would drop that absence, so resolve each value or acknowledge it as unknown."
      );
    }
    return {
      decision: "ACCEPT",
      fields: { ...suggestion.fields },
      unknownFields: [],
      confidence: suggestion.confidence,
      confidenceBasis: suggestion.confidenceBasis,
      subjectType: (input.subjectType as SubjectType | undefined) ?? null,
      subjectId: input.subjectId ?? null
    };
  }

  if (Object.keys(patch).length === 0 && Object.keys(resolution).length === 0) {
    throw new CaptureRuleError("EDIT_AND_ACCEPT requires at least one supplied field or one resolution.");
  }
  for (const [name, entry] of Object.entries(resolution)) {
    if (Object.prototype.hasOwnProperty.call(patch, name)) {
      throw new CaptureRuleError(
        `Field "${name}" is both supplied and resolved; a review may state one value for a field.`
      );
    }
  }

  const fields: CaptureFields = { ...suggestion.fields };
  const unknown = new Set(suggestion.unknownFields);

  for (const [name, value] of Object.entries(patch)) {
    fields[name] = value as FieldValue;
    unknown.delete(name);
  }

  for (const [name, entry] of Object.entries(resolution)) {
    if (entry.kind === "SUPPLIED") {
      fields[name] = entry.value;
      unknown.delete(name);
    } else {
      // The reviewer says this is not known. The previous value is removed, not kept as a number.
      fields[name] = null;
      unknown.add(name);
    }
  }

  const unresolved = [...unknown].filter((name) => fields[name] !== null);
  if (unresolved.length > 0) {
    throw new CaptureRuleError(
      `This review leaves ${unresolved.join(", ")} neither supplied nor acknowledged as unknown.`
    );
  }

  // A null value is an absence, and every absence is named: a reviewer who supplies `null`
  // has said "unknown", not "zero", and the record must be readable that way.
  for (const [name, value] of Object.entries(fields)) {
    if (value === null) unknown.add(name);
  }
  const unknownFields = [...unknown].sort();
  assertValueMeansWhatItSays(fields, unknownFields);

  return {
    decision: "EDIT_AND_ACCEPT",
    fields,
    unknownFields,
    confidence: input.confidence ?? suggestion.confidence,
    confidenceBasis:
      input.confidence && input.confidence !== suggestion.confidence
        ? `Set by the reviewing human; the proposal said ${suggestion.confidence} (${suggestion.confidenceBasis}).`
        : `${suggestion.confidenceBasis}; values resolved by a human at review.`,
    subjectType: (input.subjectType as SubjectType | undefined) ?? null,
    subjectId: input.subjectId ?? null
  };
}
