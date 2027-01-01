/**
 * The provider-neutral proposal boundary for directive D3 item 14.
 *
 * This module is Prisma-free and holds the only code path by which a model's output can enter the
 * product. It exists so that "a proposal is not a record" is enforced in one readable place.
 *
 * Three rules are enforced here rather than in prose:
 *
 *   1. **Unknown is not zero.** Every value the provider did not actually read must be named in
 *      `unknownFields` and must be absent or `null` in `fields`. A proposal that admits it did not
 *      read a quantity and then writes `0` for it is refused, because that is exactly how an
 *      unknown becomes a number nobody questioned.
 *   2. **Evidence must be traceable.** Every proposal carries the excerpt it rests on, and that
 *      excerpt must appear in the text we handed the provider. A provider that cites evidence we
 *      cannot find is not partially trusted; its whole response is refused.
 *   3. **Absence is recorded, never thrown away.** A deployment with no capture provider, an
 *      endpoint that times out, and a provider that answers with nothing usable are three
 *      distinguishable results. None of them is thrown, and none of them is silently treated as
 *      "no suggestions today".
 */

export const SUGGESTION_KINDS = [
  "FEED_STOCK_NOTE",
  "MORTALITY_NOTE",
  "HARVEST_NOTE",
  "MAINTENANCE_NOTE",
  "FINANCE_NOTE",
  "OBSERVATION",
  "UNCLASSIFIED"
] as const;

export const CONFIDENCE_BANDS = ["HIGH", "MEDIUM", "LOW", "UNKNOWN"] as const;

export type SuggestionKind = (typeof SUGGESTION_KINDS)[number];
export type ConfidenceBand = (typeof CONFIDENCE_BANDS)[number];

export type FieldValue = string | number | boolean | null;
export type CaptureFields = Record<string, FieldValue>;

/** The instruction the provider is given is server-owned, so a caller cannot re-task the model. */
export const CAPTURE_CONTRACT = "arkadia.farmos.ai-capture/1";

export const CAPTURE_ENV = {
  transport: "FARMOS_CAPTURE_PROVIDER",
  endpoint: "FARMOS_CAPTURE_ENDPOINT",
  model: "FARMOS_CAPTURE_MODEL",
  credentialRef: "FARMOS_CAPTURE_CREDENTIAL_REF",
  timeoutMs: "FARMOS_CAPTURE_TIMEOUT_MS"
} as const;

/**
 * A capture credential may only be resolved from a dedicated variable. A `credentialRef` of
 * `DATABASE_URL` must never be able to turn a database password into a provider token.
 */
const CREDENTIAL_REF = /^FARMOS_CAPTURE_[A-Z0-9_]{3,60}$/;

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export const MAX_CAPTURE_TEXT = 20000;
export const MAX_PROPOSALS = 10;
const DEFAULT_TIMEOUT_MS = 8000;
const MAX_TIMEOUT_MS = 20000;
const MIN_QUOTE_LENGTH = 8;
const MAX_ATTEMPTS = 3;

export type ProviderDescriptor = {
  transport: string;
  name: string;
  model: string | null;
  endpoint: string;
  credentialRef: string | null;
  timeoutMs: number;
};

export type ProviderResolution =
  | { state: "CONFIGURED"; provider: ProviderDescriptor }
  | { state: "NOT_CONFIGURED"; reason: string };

export type ProposalCandidate = {
  kind: SuggestionKind;
  title: string;
  detail: string;
  evidenceQuote: string;
  confidence: ConfidenceBand;
  confidenceBasis: string;
  fields: CaptureFields;
  unknownFields: string[];
};

export type ProposalRequest = {
  sourceKind: string;
  sourceRef: string | null;
  text: string;
};

export type ProposalOutcome =
  | { ok: true; provider: ProviderDescriptor; candidates: ProposalCandidate[] }
  | {
      ok: false;
      provider: ProviderDescriptor | null;
      state: "NOT_CONFIGURED" | "FAILED" | "INVALID";
      reason: string;
    };

export class ProposalContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProposalContractError";
  }
}

function trimTo(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function isFieldValue(value: unknown): value is FieldValue {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}

function readTimeout(env: Record<string, string | undefined>): number {
  const raw = Number(env[CAPTURE_ENV.timeoutMs]);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.trunc(raw), 500), MAX_TIMEOUT_MS);
}

/**
 * Decides whether this deployment can propose at all. Absence is a state with a reason, not a
 * thrown error: the caller records it, and the product tells the operator to capture by hand.
 */
export function resolveProposalProvider(env: Record<string, string | undefined>): ProviderResolution {
  const transport = trimTo(env[CAPTURE_ENV.transport], 40);
  if (!transport) {
    return {
      state: "NOT_CONFIGURED",
      reason:
        "No AI capture provider is configured, so automated capture cannot be recorded. " +
        `Set ${CAPTURE_ENV.transport} and ${CAPTURE_ENV.endpoint} to enable it, or record the capture by hand.`
    };
  }
  if (transport !== "http-json") {
    return {
      state: "NOT_CONFIGURED",
      reason: `Unsupported capture transport "${transport}"; only http-json is implemented.`
    };
  }

  const rawEndpoint = trimTo(env[CAPTURE_ENV.endpoint], 2000);
  if (!rawEndpoint) {
    return {
      state: "NOT_CONFIGURED",
      reason: `${CAPTURE_ENV.endpoint} is required when a capture provider is configured.`
    };
  }

  let url: URL;
  try {
    url = new URL(rawEndpoint);
  } catch {
    return { state: "NOT_CONFIGURED", reason: `${CAPTURE_ENV.endpoint} is not a valid URL.` };
  }
  if (url.username || url.password) {
    return {
      state: "NOT_CONFIGURED",
      reason: "The capture endpoint must not carry credentials in the URL."
    };
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) {
    return {
      state: "NOT_CONFIGURED",
      reason: "The capture endpoint must be HTTPS; plain HTTP is permitted only on loopback."
    };
  }

  const credentialRef = trimTo(env[CAPTURE_ENV.credentialRef], 80);
  if (credentialRef) {
    if (!CREDENTIAL_REF.test(credentialRef)) {
      return {
        state: "NOT_CONFIGURED",
        reason:
          `A capture credential must be named by a dedicated variable matching FARMOS_CAPTURE_*; ` +
          `"${credentialRef}" is refused.`
      };
    }
    // Fail closed rather than sending an unauthenticated request to an endpoint that expects auth.
    if (!trimTo(env[credentialRef], 4000)) {
      return {
        state: "NOT_CONFIGURED",
        reason: `The capture credential variable ${credentialRef} is named but not set.`
      };
    }
  }

  return {
    state: "CONFIGURED",
    provider: {
      transport,
      name: "http-json",
      model: trimTo(env[CAPTURE_ENV.model], 120),
      endpoint: url.toString(),
      credentialRef: credentialRef ?? null,
      timeoutMs: readTimeout(env)
    }
  };
}

function normaliseWhitespace(value: string): string {
  return value
    .replace(/[\u2018\u2019\u201c\u201d]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** Is the excerpt the proposal rests on actually in the text we gave the provider? */
export function evidenceIsTraceable(quote: string, sourceText: string): boolean {
  const needle = normaliseWhitespace(quote);
  if (needle.length < MIN_QUOTE_LENGTH) return false;
  return normaliseWhitespace(sourceText).includes(needle);
}

/**
 * Strict validation of one candidate. It throws rather than repairing the payload, because a
 * repaired proposal would carry values nobody wrote.
 */
export function parseCandidate(raw: unknown, sourceText: string): ProposalCandidate {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new ProposalContractError("A proposal must be an object.");
  }
  const candidate = raw as Record<string, unknown>;

  const kind = candidate.kind;
  if (typeof kind !== "string" || !(SUGGESTION_KINDS as readonly string[]).includes(kind)) {
    throw new ProposalContractError(`Proposal kind "${String(kind)}" is not a declared capture kind.`);
  }

  const confidence = candidate.confidence;
  if (typeof confidence !== "string" || !(CONFIDENCE_BANDS as readonly string[]).includes(confidence)) {
    throw new ProposalContractError(`Proposal confidence "${String(confidence)}" is not a declared band.`);
  }

  const title = trimTo(candidate.title, 200);
  const detail = trimTo(candidate.detail, 4000);
  const evidenceQuote = trimTo(candidate.evidenceQuote, 600);
  const confidenceBasis = trimTo(candidate.confidenceBasis, 400);
  if (!title) throw new ProposalContractError("A proposal must carry a title of at most 200 characters.");
  if (!detail) throw new ProposalContractError("A proposal must carry detail of at most 4000 characters.");
  if (!evidenceQuote) throw new ProposalContractError("A proposal must carry the excerpt it rests on.");
  if (!confidenceBasis) throw new ProposalContractError("A proposal must state the basis of its confidence.");
  if (!evidenceIsTraceable(evidenceQuote, sourceText)) {
    throw new ProposalContractError(
      "The quoted evidence does not appear in the captured text, so the proposal cannot be trusted."
    );
  }

  if (typeof candidate.fields !== "object" || candidate.fields === null || Array.isArray(candidate.fields)) {
    throw new ProposalContractError("A proposal's fields must be an object.");
  }
  const fields: CaptureFields = {};
  for (const [name, value] of Object.entries(candidate.fields as Record<string, unknown>)) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/.test(name)) {
      throw new ProposalContractError(`Field name "${name}" is not a plain identifier.`);
    }
    if (!isFieldValue(value)) {
      throw new ProposalContractError(`Field "${name}" must be a string, number, boolean or null.`);
    }
    fields[name] = value;
  }

  if (!Array.isArray(candidate.unknownFields)) {
    throw new ProposalContractError("A proposal must declare unknownFields, even when it is empty.");
  }
  const unknownFields: string[] = [];
  for (const name of candidate.unknownFields) {
    if (typeof name !== "string" || !/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/.test(name)) {
      throw new ProposalContractError(`Unknown field name "${String(name)}" is not a plain identifier.`);
    }
    if (unknownFields.includes(name)) {
      throw new ProposalContractError(`Unknown field "${name}" is declared twice.`);
    }
    const recorded = fields[name];
    if (recorded !== undefined && recorded !== null) {
      throw new ProposalContractError(
        `Field "${name}" is declared unknown but carries the value ${JSON.stringify(recorded)}; ` +
          "an unread value must stay unrecorded rather than become a number."
      );
    }
    unknownFields.push(name);
  }
  // A null value and a declared-unknown field are the same statement, so they must agree: a null
  // that is not declared unknown would be an absence with no name attached to it.
  for (const [name, value] of Object.entries(fields)) {
    if (value === null && !unknownFields.includes(name)) {
      throw new ProposalContractError(
        `Field "${name}" is null but is not declared in unknownFields; an absence must be named.`
      );
    }
  }

  return {
    kind: kind as SuggestionKind,
    title,
    detail,
    evidenceQuote,
    confidence: confidence as ConfidenceBand,
    confidenceBasis,
    fields,
    unknownFields
  };
}

/** Parses a whole provider response; one untrustworthy proposal refuses the response. */
export function parseProposals(payload: unknown, sourceText: string): ProposalCandidate[] {
  const container =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? (payload as Record<string, unknown>).proposals
      : undefined;
  if (!Array.isArray(container)) {
    throw new ProposalContractError('A provider response must be an object with a "proposals" array.');
  }
  if (container.length > MAX_PROPOSALS) {
    throw new ProposalContractError(`A provider response may carry at most ${MAX_PROPOSALS} proposals.`);
  }
  return container.map((entry) => parseCandidate(entry, sourceText));
}

/** The request body. The instruction is server-owned so a caller cannot re-task the model. */
export function buildProposalBody(request: ProposalRequest): string {
  return JSON.stringify({
    contract: CAPTURE_CONTRACT,
    source: { kind: request.sourceKind, ref: request.sourceRef },
    text: request.text,
    rules: {
      neverInvent: true,
      unknownFieldsMustBeNull: true,
      evidenceQuoteMustBeVerbatim: true,
      kinds: SUGGESTION_KINDS,
      confidenceBands: CONFIDENCE_BANDS
    }
  });
}

export type TransportResult = { status: number; text: string };
export type Transport = (args: {
  endpoint: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}) => Promise<TransportResult>;

const defaultTransport: Transport = async ({ endpoint, headers, body, timeoutMs }) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(endpoint, { method: "POST", headers, body, signal: controller.signal });
    return { status: response.status, text: await response.text() };
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Asks the provider for proposals. It never throws: a delivery failure, a refused request and an
 * unusable payload are all results, because the caller has to record them either way.
 *
 * A `4xx` is final and is not retried; a transport error or a `5xx` is retried within a small
 * bounded budget, because a capture note is worth three attempts and not an unbounded queue.
 */
export async function proposeWithProvider(
  env: Record<string, string | undefined>,
  request: ProposalRequest,
  transport: Transport = defaultTransport
): Promise<ProposalOutcome> {
  const resolution = resolveProposalProvider(env);
  if (resolution.state !== "CONFIGURED") {
    return { ok: false, provider: null, state: "NOT_CONFIGURED", reason: resolution.reason };
  }
  const { provider } = resolution;
  if (request.text.trim().length === 0) {
    return { ok: false, provider, state: "INVALID", reason: "The captured text is empty." };
  }
  if (request.text.length > MAX_CAPTURE_TEXT) {
    return {
      ok: false,
      provider,
      state: "INVALID",
      reason: `The captured text exceeds ${MAX_CAPTURE_TEXT} characters.`
    };
  }

  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  const secret = provider.credentialRef ? trimTo(env[provider.credentialRef], 4000) : null;
  if (secret) headers.authorization = `Bearer ${secret}`;
  const body = buildProposalBody(request);

  let lastReason = "The capture provider did not answer.";
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    let result: TransportResult;
    try {
      result = await transport({ endpoint: provider.endpoint, headers, body, timeoutMs: provider.timeoutMs });
    } catch (error) {
      lastReason = `The capture provider request failed: ${error instanceof Error ? error.message : "unknown error"}.`;
      continue;
    }

    if (result.status >= 500) {
      lastReason = `The capture provider answered ${result.status}.`;
      continue;
    }
    if (result.status >= 400) {
      // Final: a refused request is not made more acceptable by repeating it.
      return {
        ok: false,
        provider,
        state: "FAILED",
        reason: `The capture provider refused the request with ${result.status}.`
      };
    }

    let payload: unknown;
    try {
      payload = JSON.parse(result.text);
    } catch {
      return { ok: false, provider, state: "INVALID", reason: "The capture provider did not return JSON." };
    }

    let proposals: ProposalCandidate[];
    try {
      proposals = parseProposals(payload, request.text);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "The capture provider returned an unusable payload.";
      return { ok: false, provider, state: "INVALID", reason };
    }

    if (proposals.length === 0) {
      return { ok: false, provider, state: "FAILED", reason: "The capture provider returned no proposals." };
    }
    return { ok: true, provider, candidates: proposals };
  }

  return { ok: false, provider, state: "FAILED", reason: lastReason };
}
