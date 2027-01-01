/**
 * The proposal boundary is the only door a model's output can come through, so these are the
 * guards for directive D3 item 14's two hardest requirements: an unread value never becomes a
 * number, and a proposal we cannot trace back to the text it cites is not partially trusted.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CAPTURE_CONTRACT,
  CAPTURE_ENV,
  MAX_CAPTURE_TEXT,
  ProposalContractError,
  buildProposalBody,
  evidenceIsTraceable,
  parseCandidate,
  parseProposals,
  proposeWithProvider,
  resolveProposalProvider,
  type Transport
} from "../../src/lib/ai-capture/proposal";

const SOURCE = "Pond 3 note: 14 dead tilapia found this morning. Feed store is nearly empty.";

function configuredEnv(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    [CAPTURE_ENV.transport]: "http-json",
    [CAPTURE_ENV.endpoint]: "https://capture.example.test/propose",
    [CAPTURE_ENV.model]: "capture-small",
    ...overrides
  };
}

function candidate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "MORTALITY_NOTE",
    title: "14 tilapia found dead in Pond 3",
    detail: "A mortality note for pond 3.",
    evidenceQuote: "14 dead tilapia found this morning",
    confidence: "MEDIUM",
    confidenceBasis: "The note states a count and a pond.",
    fields: { pond: "Pond 3", count: 14 },
    unknownFields: [],
    ...overrides
  };
}

function recorder(results: Array<{ status: number; text: string } | Error>) {
  const calls: Array<{ endpoint: string; headers: Record<string, string>; body: string; timeoutMs: number }> = [];
  const transport: Transport = async (args) => {
    calls.push(args);
    const next = results[Math.min(calls.length - 1, results.length - 1)];
    if (next instanceof Error) throw next;
    return next;
  };
  return { calls, transport };
}

// ---------------------------------------------------------------- provider resolution

test("an unconfigured deployment is a state with a reason, not an exception", () => {
  const resolution = resolveProposalProvider({});
  assert.equal(resolution.state, "NOT_CONFIGURED");
  if (resolution.state !== "NOT_CONFIGURED") return;
  assert.match(resolution.reason, /No AI capture provider is configured/);
  assert.match(resolution.reason, new RegExp(CAPTURE_ENV.transport));
  assert.match(resolution.reason, /record the capture by hand/);
});

test("a transport that is not implemented is refused rather than attempted", () => {
  const resolution = resolveProposalProvider(configuredEnv({ [CAPTURE_ENV.transport]: "grpc" }));
  assert.equal(resolution.state, "NOT_CONFIGURED");
  assert.match(resolution.state === "NOT_CONFIGURED" ? resolution.reason : "", /only http-json is implemented/);
});

test("the endpoint must be HTTPS, except on loopback where the test receiver lives", () => {
  const cleartext = resolveProposalProvider(configuredEnv({ [CAPTURE_ENV.endpoint]: "http://capture.example.test/propose" }));
  assert.equal(cleartext.state, "NOT_CONFIGURED");
  assert.match(cleartext.state === "NOT_CONFIGURED" ? cleartext.reason : "", /must be HTTPS/);

  const loopback = resolveProposalProvider(configuredEnv({ [CAPTURE_ENV.endpoint]: "http://127.0.0.1:4567/propose" }));
  assert.equal(loopback.state, "CONFIGURED");
});

test("an endpoint carrying credentials in its URL is refused", () => {
  const resolution = resolveProposalProvider(
    configuredEnv({ [CAPTURE_ENV.endpoint]: "https://user:secret@capture.example.test/propose" })
  );
  assert.equal(resolution.state, "NOT_CONFIGURED");
  assert.match(resolution.state === "NOT_CONFIGURED" ? resolution.reason : "", /must not carry credentials/);
});

test("a capture credential may only be named by a dedicated FARMOS_CAPTURE_* variable", () => {
  const refused = resolveProposalProvider(
    configuredEnv({ [CAPTURE_ENV.credentialRef]: "DATABASE_URL", DATABASE_URL: "postgres://x:y@h/db" })
  );
  assert.equal(refused.state, "NOT_CONFIGURED");
  assert.match(refused.state === "NOT_CONFIGURED" ? refused.reason : "", /is refused/);

  const accepted = resolveProposalProvider(
    configuredEnv({ [CAPTURE_ENV.credentialRef]: "FARMOS_CAPTURE_API_KEY", FARMOS_CAPTURE_API_KEY: "k-123" })
  );
  assert.equal(accepted.state, "CONFIGURED");
  if (accepted.state !== "CONFIGURED") return;
  assert.equal(accepted.provider.credentialRef, "FARMOS_CAPTURE_API_KEY");
  // The descriptor is safe to persist: it names the variable and never carries its value.
  assert.equal(JSON.stringify(accepted.provider).includes("k-123"), false);
});

test("a named but unset credential fails closed instead of sending an unauthenticated request", () => {
  const resolution = resolveProposalProvider(configuredEnv({ [CAPTURE_ENV.credentialRef]: "FARMOS_CAPTURE_API_KEY" }));
  assert.equal(resolution.state, "NOT_CONFIGURED");
  assert.match(resolution.state === "NOT_CONFIGURED" ? resolution.reason : "", /named but not set/);
});

test("the request timeout is bounded so a stalled provider cannot hold a request open", () => {
  const slow = resolveProposalProvider(
    configuredEnv({ [CAPTURE_ENV.endpoint]: "http://127.0.0.1:4567/p", [CAPTURE_ENV.timeoutMs]: "999999" })
  );
  assert.equal(slow.state, "CONFIGURED");
  assert.equal(slow.state === "CONFIGURED" ? slow.provider.timeoutMs : 0, 20000);

  const tiny = resolveProposalProvider(
    configuredEnv({ [CAPTURE_ENV.endpoint]: "http://127.0.0.1:4567/p", [CAPTURE_ENV.timeoutMs]: "1" })
  );
  assert.equal(tiny.state === "CONFIGURED" ? tiny.provider.timeoutMs : 0, 500);
});

// ---------------------------------------------------------------- unknown is not zero

test("unknown is not zero: a field declared unknown cannot carry a value", () => {
  for (const value of [0, "", false, "not recorded"]) {
    assert.throws(
      () => parseCandidate(candidate({ fields: { count: value }, unknownFields: ["count"] }), SOURCE),
      (error: unknown) => {
        assert.ok(error instanceof ProposalContractError);
        assert.match(error.message, /declared unknown but carries/);
        assert.match(error.message, /must stay unrecorded/);
        return true;
      },
      `a declared-unknown field carrying ${JSON.stringify(value)} must be refused`
    );
  }
});

test("a declared-unknown field is accepted when it is absent or null", () => {
  const absent = parseCandidate(candidate({ fields: { pond: "Pond 3" }, unknownFields: ["count"] }), SOURCE);
  assert.deepEqual(absent.unknownFields, ["count"]);
  assert.equal(absent.fields.count, undefined);

  const explicitNull = parseCandidate(candidate({ fields: { count: null }, unknownFields: ["count"] }), SOURCE);
  assert.equal(explicitNull.fields.count, null);
});

test("a null value that is not declared unknown is refused, because the absence has no name", () => {
  assert.throws(
    () => parseCandidate(candidate({ fields: { count: null }, unknownFields: [] }), SOURCE),
    /is null but is not declared in unknownFields/
  );
});

test("a field declared unknown twice is refused rather than deduplicated", () => {
  assert.throws(
    () => parseCandidate(candidate({ fields: { pond: "Pond 3" }, unknownFields: ["count", "count"] }), SOURCE),
    /declared twice/
  );
});

// ---------------------------------------------------------------- evidence must be traceable

test("a proposal citing evidence that is not in the source text is refused", () => {
  assert.throws(
    () => parseCandidate(candidate({ evidenceQuote: "22 dead catfish were removed" }), SOURCE),
    /does not appear in the captured text/
  );
});

test("traceability survives case, quote style and whitespace, so a faithful quote is not punished", () => {
  assert.equal(evidenceIsTraceable("  14 DEAD tilapia   found this morning ", SOURCE), true);
  const quoted = "Pond 3 note: \u201814 dead\u2019 tilapia";
  assert.equal(evidenceIsTraceable("'14 dead' tilapia", quoted), true);
  // A quote shorter than the minimum is not evidence.
  assert.equal(evidenceIsTraceable("dead", SOURCE), false);
});

test("a proposal without the excerpt it rests on is refused", () => {
  assert.throws(() => parseCandidate(candidate({ evidenceQuote: "" }), SOURCE), /must carry the excerpt/);
});

// ---------------------------------------------------------------- contract strictness

test("an undeclared suggestion kind is refused, so a new destination cannot appear by accident", () => {
  assert.throws(() => parseCandidate(candidate({ kind: "SOMETHING_NEW" }), SOURCE), /is not a declared capture kind/);
});

test("an undeclared confidence band is refused", () => {
  assert.throws(() => parseCandidate(candidate({ confidence: "0.82" }), SOURCE), /is not a declared band/);
});

test("a proposal without a stated basis for its confidence is refused", () => {
  assert.throws(() => parseCandidate(candidate({ confidenceBasis: "  " }), SOURCE), /basis of its confidence/);
});

test("nested or non-primitive field values are refused", () => {
  assert.throws(() => parseCandidate(candidate({ fields: { count: { value: 14 } } }), SOURCE), /string, number, boolean or null/);
});

test("a response that is not an object with a proposals array is refused", () => {
  assert.throws(() => parseProposals([candidate()], SOURCE), /"proposals" array/);
  assert.throws(() => parseProposals({ items: [] }, SOURCE), /"proposals" array/);
});

test("a response carrying more proposals than the product will review at once is refused", () => {
  const many = Array.from({ length: 11 }, () => candidate());
  assert.throws(() => parseProposals({ proposals: many }, SOURCE), /at most 10 proposals/);
});

test("one untrustworthy proposal refuses the whole response, not just itself", () => {
  assert.throws(
    () =>
      parseProposals({ proposals: [candidate(), candidate({ evidenceQuote: "a sentence nobody wrote" })] }, SOURCE),
    /does not appear in the captured text/
  );
});

test("the request body carries the server-owned contract, so a caller cannot re-task the model", () => {
  const body = JSON.parse(buildProposalBody({ sourceKind: "TEXT_NOTE", sourceRef: null, text: SOURCE }));
  assert.equal(body.contract, CAPTURE_CONTRACT);
  assert.equal(body.text, SOURCE);
  assert.equal(body.rules.neverInvent, true);
  assert.equal(body.rules.unknownFieldsMustBeNull, true);
  assert.ok(body.rules.kinds.includes("UNCLASSIFIED"));
});

// ---------------------------------------------------------------- delivery

test("a good response becomes candidates", async () => {
  const { calls, transport } = recorder([{ status: 200, text: JSON.stringify({ proposals: [candidate()] }) }]);
  const outcome = await proposeWithProvider(configuredEnv(), { sourceKind: "TEXT_NOTE", sourceRef: null, text: SOURCE }, transport);
  assert.equal(outcome.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].endpoint, "https://capture.example.test/propose");
  assert.equal(calls[0].headers.authorization, undefined, "no credential was named, so no header is sent");
  assert.equal(outcome.ok ? outcome.candidates[0].kind : "", "MORTALITY_NOTE");
});

test("a named credential is sent as a bearer header and is never echoed into the outcome", async () => {
  const env = configuredEnv({ [CAPTURE_ENV.credentialRef]: "FARMOS_CAPTURE_API_KEY", FARMOS_CAPTURE_API_KEY: "k-123" });
  const { calls, transport } = recorder([{ status: 200, text: JSON.stringify({ proposals: [candidate()] }) }]);
  const outcome = await proposeWithProvider(env, { sourceKind: "TEXT_NOTE", sourceRef: null, text: SOURCE }, transport);
  assert.equal(calls[0].headers.authorization, "Bearer k-123");
  assert.equal(JSON.stringify(outcome).includes("k-123"), false);
});

test("a refused request is final and is not retried", async () => {
  const { calls, transport } = recorder([{ status: 400, text: "no" }]);
  const outcome = await proposeWithProvider(configuredEnv(), { sourceKind: "TEXT_NOTE", sourceRef: null, text: SOURCE }, transport);
  assert.equal(calls.length, 1);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.ok === false ? outcome.state : "", "FAILED");
  assert.match(outcome.ok === false ? outcome.reason : "", /refused the request with 400/);
});

test("a provider error is retried within a bounded budget and then reported, never thrown", async () => {
  const { calls, transport } = recorder([{ status: 503, text: "" }]);
  const outcome = await proposeWithProvider(configuredEnv(), { sourceKind: "TEXT_NOTE", sourceRef: null, text: SOURCE }, transport);
  assert.equal(calls.length, 3);
  assert.equal(outcome.ok, false);
  assert.match(outcome.ok === false ? outcome.reason : "", /answered 503/);
});

test("a transport failure is retried and reported, never thrown", async () => {
  const { calls, transport } = recorder([new Error("ECONNREFUSED")]);
  const outcome = await proposeWithProvider(configuredEnv(), { sourceKind: "TEXT_NOTE", sourceRef: null, text: SOURCE }, transport);
  assert.equal(calls.length, 3);
  assert.equal(outcome.ok, false);
  assert.match(outcome.ok === false ? outcome.reason : "", /ECONNREFUSED/);
});

test("a provider that answers with nothing usable is reported as a failure, not as a quiet day", async () => {
  const empty = recorder([{ status: 200, text: JSON.stringify({ proposals: [] }) }]);
  const outcome = await proposeWithProvider(
    configuredEnv(),
    { sourceKind: "TEXT_NOTE", sourceRef: null, text: SOURCE },
    empty.transport
  );
  assert.equal(outcome.ok, false);
  assert.match(outcome.ok === false ? outcome.reason : "", /returned no proposals/);

  const notJson = recorder([{ status: 200, text: "not json" }]);
  const second = await proposeWithProvider(
    configuredEnv(),
    { sourceKind: "TEXT_NOTE", sourceRef: null, text: SOURCE },
    notJson.transport
  );
  assert.equal(second.ok, false);
  assert.match(second.ok === false ? second.reason : "", /did not return JSON/);
});

test("an unconfigured provider never contacts the network", async () => {
  const { calls, transport } = recorder([{ status: 200, text: "{}" }]);
  const outcome = await proposeWithProvider({}, { sourceKind: "TEXT_NOTE", sourceRef: null, text: SOURCE }, transport);
  assert.equal(calls.length, 0);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.ok === false ? outcome.state : "", "NOT_CONFIGURED");
});

test("an oversized capture is refused before it is sent", async () => {
  const { calls, transport } = recorder([{ status: 200, text: "{}" }]);
  const outcome = await proposeWithProvider(
    configuredEnv(),
    { sourceKind: "TEXT_NOTE", sourceRef: null, text: "x".repeat(MAX_CAPTURE_TEXT + 1) },
    transport
  );
  assert.equal(calls.length, 0);
  assert.equal(outcome.ok, false);
  assert.match(outcome.ok === false ? outcome.reason : "", /exceeds/);
});
