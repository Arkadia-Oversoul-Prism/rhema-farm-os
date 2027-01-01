/**
 * Directive D3 item 14 against a real database and a real HTTP receiver.
 *
 * The receiver is a `node:http` server on loopback, not a stub inside the service: what is being
 * proved is that a proposal travels over the wire, is recorded as a proposal, and becomes an
 * operational record only when a named human confirms it.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ZodError } from "zod";
import { prisma } from "../../src/lib/db";
import { ApiError } from "../../src/lib/errors";
import * as capture from "../../src/lib/services/ai-capture";
import type { Actor } from "../../src/lib/permissions";

let admin: Actor;
let manager: Actor;
let marketing: Actor;
let outsider: Actor;
let divisionA: string;
let divisionB: string;
let facilityA: string;
let facilityB: string;

let server: Server;
let endpoint: string;
let received: Array<{ body: string; headers: Record<string, string | string[] | undefined> }> = [];
let reply: (body: Record<string, unknown>) => { status: number; payload: unknown } = () => ({
  status: 200,
  payload: { proposals: [] }
});
let captureEnv: Record<string, string | undefined> = {};

async function rejected(promise: Promise<unknown>, status: number, pattern?: RegExp) {
  await assert.rejects(promise, (error: unknown) => {
    if (error instanceof ZodError) {
      assert.equal(status, 400, `input was rejected but the expected status was ${status}`);
      if (pattern) {
        const joined = error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ");
        assert.match(joined, pattern);
      }
      return true;
    }
    assert.ok(error instanceof ApiError, `expected ApiError, received ${String(error)}`);
    assert.equal(error.status, status);
    if (pattern) assert.match(error.message, pattern);
    return true;
  });
}

async function auditActionsFor(entityId: string): Promise<string[]> {
  const rows = await prisma.auditEvent.findMany({ where: { entityId }, orderBy: { createdAt: "asc" } });
  return rows.map((row) => row.action);
}

const NOTE = "Pond 3 note: 14 dead tilapia found this morning. Feed store is nearly empty.";

function proposal(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: "MORTALITY_NOTE",
    title: "14 tilapia found dead in Pond 3",
    detail: "A mortality note for pond 3 recorded this morning.",
    evidenceQuote: "14 dead tilapia found this morning",
    confidence: "MEDIUM",
    confidenceBasis: "The note names a count and a pond.",
    fields: { pond: "Pond 3", count: 14 },
    unknownFields: [],
    ...overrides
  };
}

/** A proposal that admits it could not read one value. */
function proposalWithUnknown(): Record<string, unknown> {
  return proposal({
    fields: { pond: "Pond 3" },
    unknownFields: ["count"],
    confidence: "LOW",
    confidenceBasis: "The note mentions deaths without a count I could read."
  });
}

before(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for the atomicity tests.");
  execFileSync("npx", ["prisma", "migrate", "reset", "--force", "--skip-generate", "--skip-seed"], {
    env: process.env,
    stdio: "pipe"
  });

  server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      received.push({ body, headers: request.headers });
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(body) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
      const answer = reply(parsed);
      response.writeHead(answer.status, { "content-type": "application/json" });
      response.end(JSON.stringify(answer.payload));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  endpoint = `http://127.0.0.1:${port}/propose`;
  captureEnv = { FARMOS_CAPTURE_PROVIDER: "http-json", FARMOS_CAPTURE_ENDPOINT: endpoint };

  const org = await prisma.organisation.create({ data: { name: "Capture Test Farm", currency: "NGN" } });
  const otherOrg = await prisma.organisation.create({ data: { name: "Neighbouring Farm", currency: "GHS" } });
  const a = await prisma.division.create({ data: { orgId: org.id, name: "Feed Mill", code: "FED" } });
  const b = await prisma.division.create({ data: { orgId: org.id, name: "Rabbitry", code: "RAB" } });
  const foreign = await prisma.division.create({ data: { orgId: otherOrg.id, name: "Foreign", code: "FOR" } });
  divisionA = a.id;
  divisionB = b.id;

  const adminUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Capture Admin",
      email: "capture-admin@test.local",
      passwordHash: "not-used-in-tests",
      role: "ADMIN"
    }
  });
  const managerUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Capture Chief of Operations",
      email: "capture-manager@test.local",
      passwordHash: "not-used-in-tests",
      role: "OPERATIONS_MANAGER",
      divisionAccess: { create: [{ divisionId: divisionA, level: "WRITE" }] }
    }
  });
  const marketingUser = await prisma.user.create({
    data: {
      orgId: org.id,
      name: "Capture Marketing",
      email: "capture-marketing@test.local",
      passwordHash: "not-used-in-tests",
      role: "MARKETING"
    }
  });
  const outsiderUser = await prisma.user.create({
    data: {
      orgId: otherOrg.id,
      name: "Capture Outsider",
      email: "capture-outsider@test.local",
      passwordHash: "not-used-in-tests",
      role: "ADMIN",
      divisionAccess: { create: [{ divisionId: foreign.id, level: "WRITE" }] }
    }
  });

  admin = { id: adminUser.id, orgId: adminUser.orgId, name: adminUser.name, role: "ADMIN", canAccessRecipes: true, canAccessFinance: true };
  manager = {
    id: managerUser.id,
    orgId: managerUser.orgId,
    name: managerUser.name,
    role: "OPERATIONS_MANAGER",
    canAccessRecipes: false,
    canAccessFinance: false
  };
  marketing = {
    id: marketingUser.id,
    orgId: marketingUser.orgId,
    name: marketingUser.name,
    role: "MARKETING",
    canAccessRecipes: false,
    canAccessFinance: false
  };
  outsider = { id: outsiderUser.id, orgId: outsiderUser.orgId, name: outsiderUser.name, role: "ADMIN", canAccessRecipes: true, canAccessFinance: true };

  const one = await prisma.location.create({ data: { divisionId: divisionA, name: "Pond 3", kind: "FARM" } });
  const two = await prisma.location.create({ data: { divisionId: divisionB, name: "Rabbit Shed 1", kind: "FARM" } });
  facilityA = one.id;
  facilityB = two.id;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await prisma.$disconnect();
});

function ask(overrides: Record<string, unknown> = {}, actor: Actor = admin) {
  return capture.requestCapture(
    actor,
    { divisionId: divisionA, sourceKind: "TEXT_NOTE", sourceRef: "notebook-2026-12-31", text: NOTE, ...overrides },
    captureEnv
  );
}

// ---------------------------------------------------------------- a proposal is not a record

test("a proposed capture is recorded as a proposal and creates no operational record", async () => {
  reply = () => ({ status: 200, payload: { proposals: [proposal()] } });
  const before = await prisma.knowledgeCapture.count();

  const run = await ask(undefined, manager);
  assert.equal(run.outcome, "PROPOSED");
  assert.equal(run.suggestionCount, 1);
  assert.equal(run.divisionId, divisionA);
  assert.equal(run.providerState, "CONFIGURED");
  assert.equal(run.suggestions[0].reviewState, "PENDING");
  assert.deepEqual(run.suggestions[0].unknownFields, []);
  assert.equal(run.suggestions[0].knowledgeCaptureId, null);

  assert.equal(await prisma.knowledgeCapture.count(), before, "a proposal must not create an operational record");
  assert.deepEqual(await auditActionsFor(run.id), ["ai_capture.run.request"]);
});

test("the provider receives the note and the server-owned contract, and nothing else", async () => {
  received = [];
  reply = () => ({ status: 200, payload: { proposals: [proposal()] } });
  await ask(undefined, manager);

  assert.equal(received.length, 1);
  const body = JSON.parse(received[0].body) as Record<string, unknown>;
  assert.equal(body.contract, "arkadia.farmos.ai-capture/1");
  assert.equal(body.text, NOTE);
  assert.deepEqual(body.source, { kind: "TEXT_NOTE", ref: "notebook-2026-12-31" });
  assert.equal(body.rules !== undefined && (body.rules as Record<string, unknown>).unknownFieldsMustBeNull, true);
  assert.equal(received[0].headers.authorization, undefined);
});

test("suggestions are returned in declared order", async () => {
  reply = () => ({
    status: 200,
    payload: {
      proposals: [
        proposal(),
        proposal({ kind: "FEED_STOCK_NOTE", title: "Feed store nearly empty", evidenceQuote: "Feed store is nearly empty" })
      ]
    }
  });
  const run = await ask(undefined, manager);
  assert.deepEqual(
    run.suggestions.map((suggestion) => suggestion.ordinal),
    [1, 2]
  );
  assert.equal(run.suggestions[1].kind, "FEED_STOCK_NOTE");
});

// ---------------------------------------------------------------- absence is recorded

test("a deployment with no capture provider records the attempt and creates nothing", async () => {
  const before = await prisma.knowledgeCapture.count();
  const run = await capture.requestCapture(
    manager,
    { divisionId: divisionA, sourceKind: "TEXT_NOTE", text: NOTE },
    {}
  );
  assert.equal(run.outcome, "PROVIDER_NOT_CONFIGURED");
  assert.equal(run.providerState, "NOT_CONFIGURED");
  assert.equal(run.suggestionCount, 0);
  assert.match(run.failureReason ?? "", /No AI capture provider is configured/);
  assert.match(run.failureReason ?? "", /record the capture by hand/);
  assert.equal(await prisma.knowledgeCapture.count(), before);
});

test("a provider that fails is recorded as a failure rather than as a quiet day", async () => {
  reply = () => ({ status: 503, payload: {} });
  const run = await ask(undefined, manager);
  assert.equal(run.outcome, "PROVIDER_FAILED");
  assert.equal(run.suggestionCount, 0);
  assert.match(run.failureReason ?? "", /503/);
  assert.equal(run.suggestions.length, 0);
});

test("a proposal citing evidence that is not on the note never enters the ledger", async () => {
  reply = () => ({ status: 200, payload: { proposals: [proposal({ evidenceQuote: "we sold 400 fish to Lagos" })] } });
  const run = await ask(undefined, manager);
  assert.equal(run.outcome, "PROVIDER_FAILED");
  assert.equal(run.suggestionCount, 0);
  assert.equal(await prisma.aICaptureSuggestion.count({ where: { runId: run.id } }), 0);
  assert.match(run.failureReason ?? "", /does not appear in the captured text/);
});

// ---------------------------------------------------------------- human verification

test("unknown is not zero: a proposal with an unread value cannot be accepted unchanged", async () => {
  reply = () => ({ status: 200, payload: { proposals: [proposalWithUnknown()] } });
  const run = await ask();
  const suggestion = run.suggestions[0];
  assert.deepEqual(suggestion.unknownFields, ["count"]);

  await rejected(
    capture.reviewSuggestion(manager, suggestion.id, { decision: "ACCEPT" }),
    400,
    /records count as unknown/
  );

  const stillPending = await prisma.aICaptureSuggestion.findUniqueOrThrow({ where: { id: suggestion.id } });
  assert.equal(stillPending.reviewState, "PENDING");
  assert.equal(stillPending.knowledgeCaptureId, null);
  assert.equal(await prisma.knowledgeCapture.count({ where: { sourceRunId: run.id } }), 0);
});

test("a review that leaves an unknown field unresolved is refused, so nothing is silently lost", async () => {
  reply = () => ({ status: 200, payload: { proposals: [proposalWithUnknown()] } });
  const run = await ask();
  const suggestion = run.suggestions[0];

  await rejected(
    capture.reviewSuggestion(manager, suggestion.id, { decision: "EDIT_AND_ACCEPT", fields: { pond: "Pond 3" } }),
    400,
    /neither supplied nor acknowledged as unknown/
  );
  assert.equal(await prisma.knowledgeCapture.count({ where: { sourceRunId: run.id } }), 0);
});

test("accepting a proposal with nothing unknown promotes it with its provenance recorded", async () => {
  reply = () => ({ status: 200, payload: { proposals: [proposal()] } });
  const run = await ask();
  const suggestion = run.suggestions[0];

  const result = await capture.reviewSuggestion(manager, suggestion.id, { decision: "ACCEPT" });
  assert.equal(result.decision, "ACCEPT");
  assert.ok(result.capture);

  const stored = await prisma.knowledgeCapture.findUniqueOrThrow({ where: { id: result.capture.id } });
  assert.equal(stored.provenance, "AI_ASSISTED_HUMAN_CONFIRMED");
  assert.equal(stored.verification, "VERIFIED");
  assert.equal(stored.confirmedById, manager.id);
  assert.equal(stored.sourceRunId, run.id);
  assert.equal(stored.evidenceQuote, "14 dead tilapia found this morning");
  assert.deepEqual(stored.unknownFields, []);
  assert.equal((stored.fields as Record<string, unknown>).count, 14);

  const after = await prisma.aICaptureSuggestion.findUniqueOrThrow({ where: { id: suggestion.id } });
  assert.equal(after.reviewState, "ACCEPTED");
  assert.equal(after.reviewedById, manager.id);
  assert.equal(after.knowledgeCaptureId, stored.id);
  assert.deepEqual(await auditActionsFor(stored.id), ["ai_capture.suggestion.accept"]);

  const event = await prisma.auditEvent.findFirstOrThrow({
    where: { entityId: stored.id, action: "ai_capture.suggestion.accept" }
  });
  const context = event.context as Record<string, unknown>;
  assert.equal(context.suggestionId, suggestion.id);
  assert.equal(context.provider, "http-json");
  assert.equal(context.decision, "ACCEPT");
});

test("a human may supply the value the model could not read", async () => {
  reply = () => ({ status: 200, payload: { proposals: [proposalWithUnknown()] } });
  const run = await ask();
  const suggestion = run.suggestions[0];

  const result = await capture.reviewSuggestion(manager, suggestion.id, {
    decision: "EDIT_AND_ACCEPT",
    fields: { count: 14 },
    note: "Counted the carcasses at the pond."
  });
  const stored = await prisma.knowledgeCapture.findUniqueOrThrow({ where: { id: result.capture!.id } });
  assert.equal((stored.fields as Record<string, unknown>).count, 14);
  assert.deepEqual(stored.unknownFields, []);

  const row = await prisma.aICaptureSuggestion.findUniqueOrThrow({ where: { id: suggestion.id } });
  assert.equal(row.reviewState, "EDITED_AND_ACCEPTED");
  assert.equal(row.reviewNote, "Counted the carcasses at the pond.");
});

test("a human may acknowledge a value as unknown, and it is stored as null rather than zero", async () => {
  reply = () => ({ status: 200, payload: { proposals: [proposalWithUnknown()] } });
  const run = await ask();
  const suggestion = run.suggestions[0];

  const result = await capture.reviewSuggestion(manager, suggestion.id, {
    decision: "EDIT_AND_ACCEPT",
    resolution: { count: { kind: "UNKNOWN", note: "Nobody counted the carcasses." } },
    note: "The note was written after the pond was cleared."
  });
  const stored = await prisma.knowledgeCapture.findUniqueOrThrow({ where: { id: result.capture!.id } });
  const fields = stored.fields as Record<string, unknown>;
  assert.equal(fields.count, null, "an acknowledged unknown must never become 0");
  assert.notEqual(fields.count, 0);
  assert.deepEqual(stored.unknownFields, ["count"]);

  const resolution = (await prisma.aICaptureSuggestion.findUniqueOrThrow({ where: { id: suggestion.id } })).resolution;
  assert.deepEqual(resolution, { count: { kind: "UNKNOWN", note: "Nobody counted the carcasses." } });
});

test("a human may withdraw a value the model read and record it as unknown", async () => {
  reply = () => ({ status: 200, payload: { proposals: [proposal()] } });
  const run = await ask();
  const suggestion = run.suggestions[0];

  const result = await capture.reviewSuggestion(manager, suggestion.id, {
    decision: "EDIT_AND_ACCEPT",
    resolution: { count: { kind: "UNKNOWN" } },
    note: "The number on the note was for a different pond."
  });
  const stored = await prisma.knowledgeCapture.findUniqueOrThrow({ where: { id: result.capture!.id } });
  assert.equal((stored.fields as Record<string, unknown>).count, null);
  assert.deepEqual(stored.unknownFields, ["count"]);
});

test("a rejection must say why and creates no record", async () => {
  reply = () => ({ status: 200, payload: { proposals: [proposal()] } });
  const run = await ask();
  const suggestion = run.suggestions[0];

  await rejected(capture.reviewSuggestion(manager, suggestion.id, { decision: "REJECT" }), 400, /must record why/);

  const result = await capture.reviewSuggestion(manager, suggestion.id, {
    decision: "REJECT",
    note: "This note belongs to the rabbitry, not the feed mill."
  });
  assert.equal(result.decision, "REJECT");
  assert.equal(result.capture, null);
  assert.equal(await prisma.knowledgeCapture.count({ where: { sourceRunId: run.id } }), 0);

  const row = await prisma.aICaptureSuggestion.findUniqueOrThrow({ where: { id: suggestion.id } });
  assert.equal(row.reviewState, "REJECTED");
  assert.deepEqual(await auditActionsFor(suggestion.id), ["ai_capture.suggestion.reject"]);
});

test("a reviewed suggestion cannot be reviewed again, so one proposal yields at most one record", async () => {
  reply = () => ({ status: 200, payload: { proposals: [proposal()] } });
  const run = await ask();
  const suggestion = run.suggestions[0];

  await capture.reviewSuggestion(manager, suggestion.id, { decision: "ACCEPT" });
  await rejected(capture.reviewSuggestion(manager, suggestion.id, { decision: "ACCEPT" }), 409, /already reviewed/);
  assert.equal(await prisma.knowledgeCapture.count({ where: { sourceRunId: run.id } }), 1);
});

// ---------------------------------------------------------------- authority

test("a role without operations authority cannot ask for or confirm a capture", async () => {
  reply = () => ({ status: 200, payload: { proposals: [proposal()] } });
  await rejected(ask(undefined, marketing), 403, /not allowed to record operations data/);

  const run = await ask();
  await rejected(
    capture.reviewSuggestion(marketing, run.suggestions[0].id, { decision: "ACCEPT" }),
    403,
    /not allowed to record operations data/
  );
});

test("an operator outside the division cannot capture into it", async () => {
  reply = () => ({ status: 200, payload: { proposals: [proposal()] } });
  await rejected(ask(undefined, outsider), 403, /not part of your organisation/);
});

test("a division without access cannot be read, and listing is scoped to what the actor may see", async () => {
  reply = () => ({ status: 200, payload: { proposals: [proposal()] } });
  const run = await ask();

  await rejected(capture.getCaptureRun(outsider, run.id), 403, /not part of your organisation/);

  const outsiderRuns = await capture.listCaptureRuns(outsider);
  assert.equal(outsiderRuns.length, 0, "another organisation sees none of this workspace's runs");

  const managerRuns = await capture.listCaptureRuns(manager);
  assert.ok(managerRuns.some((row) => row.id === run.id));
});

// ---------------------------------------------------------------- subject binding

test("a capture may be attached to a record in its own division", async () => {
  reply = () => ({ status: 200, payload: { proposals: [proposal()] } });
  const run = await ask();
  const result = await capture.reviewSuggestion(manager, run.suggestions[0].id, {
    decision: "ACCEPT",
    subjectType: "FACILITY",
    subjectId: facilityA
  });
  assert.equal(result.capture?.subjectType, "FACILITY");
  assert.equal(result.capture?.subjectId, facilityA);
});

test("a capture cannot be attached to a record in another division, and a missing subject is refused", async () => {
  reply = () => ({ status: 200, payload: { proposals: [proposal()] } });
  const run = await ask();

  await rejected(
    capture.reviewSuggestion(manager, run.suggestions[0].id, {
      decision: "ACCEPT",
      subjectType: "FACILITY",
      subjectId: facilityB
    }),
    403,
    /belongs to another division/
  );
  await rejected(
    capture.reviewSuggestion(manager, run.suggestions[0].id, {
      decision: "ACCEPT",
      subjectType: "FACILITY",
      subjectId: "does-not-exist"
    }),
    404,
    /No facility exists/
  );
  await rejected(
    capture.reviewSuggestion(manager, run.suggestions[0].id, { decision: "ACCEPT", subjectType: "FACILITY" }),
    400,
    /both subjectType and subjectId/
  );

  const row = await prisma.aICaptureSuggestion.findUniqueOrThrow({ where: { id: run.suggestions[0].id } });
  assert.equal(row.reviewState, "PENDING", "a refused binding must not consume the proposal");
});

// ---------------------------------------------------------------- the path without a model

test("a human can record the same capture without any model, and its provenance says so", async () => {
  const stored = await capture.recordKnowledgeCapture(manager, {
    divisionId: divisionA,
    title: "Feed store level",
    detail: "The feed store was empty on the morning of 31 December.",
    fields: { estimatedSacks: 0 },
    unknownFields: ["exactWeight"],
    subjectType: "FACILITY",
    subjectId: facilityA
  });

  assert.equal(stored.provenance, "PRIMARY_HUMAN_RECORDED");
  assert.equal(stored.verification, "VERIFIED");
  assert.equal(stored.confirmedById, manager.id);
  assert.equal((stored.fields as Record<string, unknown>).estimatedSacks, 0, "a stated zero is a value, not an absence");
  assert.equal((stored.fields as Record<string, unknown>).exactWeight, null, "an unknown is an absence, not zero");
  assert.deepEqual(stored.unknownFields, ["exactWeight"]);
  assert.deepEqual(await auditActionsFor(stored.id), ["knowledge_capture.record"]);
});

test("a human-recorded capture cannot declare a value both known and unknown", async () => {
  await rejected(
    capture.recordKnowledgeCapture(manager, {
      divisionId: divisionA,
      title: "Contradiction",
      detail: "This payload contradicts itself about a quantity.",
      fields: { sacks: 4 },
      unknownFields: ["sacks"]
    }),
    400,
    /declared unknown but carries/
  );
});

test("a recorded capture is readable by an operator in its division and refused to anyone else", async () => {
  const stored = await capture.recordKnowledgeCapture(manager, {
    divisionId: divisionA,
    title: "Pond 3 aeration",
    detail: "The aerator on pond 3 runs at night only.",
    fields: { pond: "Pond 3" }
  });

  const read = await capture.getKnowledgeCapture(manager, stored.id);
  assert.equal(read.title, "Pond 3 aeration");
  await rejected(capture.getKnowledgeCapture(outsider, stored.id), 403, /not part of your organisation/);

  const listed = await capture.listKnowledgeCaptures(manager, { divisionId: divisionA });
  assert.ok(listed.some((row) => row.id === stored.id));
  assert.equal((await capture.listKnowledgeCaptures(outsider)).length, 0);
});
