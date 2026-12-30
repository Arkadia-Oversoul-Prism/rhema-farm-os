# Farm OS domain 14 — AI-assisted knowledge capture with human verification

Directive §D.3 item 14, and the provenance rules §D.3 states as a whole: *unknown is not zero*, and
*an AI-generated or reconstructed record must not silently become confirmed operational data*.
Measured at `45a03db` (base of this branch, the head of the farm stack `#14 → #15 → #16 → #17`).

## The gap this closes

The domain contract measured domain 14 as `PARTIAL` and said why in its own words:

> Human-verified import half exists; no model or provider integration in `src/`, so AI-assist is
> absent

The reconstruction pipeline (`src/lib/historical-import.ts`) already classifies an offline package
and can mark a row `ELIGIBLE_AFTER_HUMAN_CONFIRMATION`. That is a batch analyst reading files a
person exported. Nothing in `src/` could take a note or a photograph caption, ask a model what it
says, show that answer to somebody who was there, and record the result of that conversation.

A farm writes knowledge down all day — on a whiteboard, in a notebook, into a chat message about a
pond. The product could not accept any of it without a human retyping it into a form that already
assumed the human knew every field.

## What was built

Three records, and the distinction between them is the whole design.

| Record | What it is | What may read it |
| --- | --- | --- |
| `AICaptureRun` | one capture attempt: the text, who asked, which provider answered, what came back | the capture surface |
| `AICaptureSuggestion` | one proposal: a guess with the excerpt it rests on and the values it could not read | the review surface |
| `KnowledgeCapture` | an operational record, created **only** by a named human confirming a proposal | every surface, like any other record |

`src/lib/ai-capture/proposal.ts` is the only door a model's output can come through. It is
Prisma-free and enforces three rules:

1. **Unknown is not zero.** A proposal must name every value it could not read in `unknownFields`,
   and that field must be absent or `null` in `fields`. A proposal that writes `0` for a value it
   admits it did not read is refused, and so is a `null` that is not declared unknown — an absence
   must have a name.
2. **Evidence must be traceable.** Every proposal carries the excerpt it rests on, and the excerpt
   must appear in the text we handed the provider. A provider that cites a sentence nobody wrote is
   not partially trusted: its whole response is refused and no suggestion is stored.
3. **Absence is recorded.** No provider configured, a transport failure, and a provider that
   answers with nothing usable are three recorded outcomes on the run, not three ways of looking
   like a quiet day.

`src/lib/ai-capture/review.ts` is the human half, as pure arithmetic. The rule that matters:

- **`ACCEPT` is refused when the proposal recorded an unknown.** Confirming such a proposal
  unchanged would write its fields and drop the absence, which is exactly how an unknown becomes a
  number nobody questioned. The reviewer must either supply the value or acknowledge the unknown.
- **An acknowledged unknown is stored `null` and named in `unknownFields`** — never `0`.
- A reviewer may also *withdraw* a value the model read ("that number was for a different pond"),
  which stores `null` and records the resolution beside the decision.
- `EDIT_AND_ACCEPT` that leaves an unknown neither supplied nor acknowledged is refused, rather than
  defaulted.
- A `REJECT` must record why, and creates nothing.

## The path without a model

`POST /api/knowledge-captures` records a capture a human wrote themselves, with
`provenance = PRIMARY_HUMAN_RECORDED`. `KnowledgeProvenance` is a separate enum from
`HarvestProvenance` and `InventoryProvenance` on purpose: a payload that says "harvest provenance"
about a knowledge record is a category error the types forbid. Because this path exists, the AI
path is optional rather than load-bearing — which is the only honest way to ship a feature whose
provider may not be configured in a given deployment.

## Configuration

| Variable | Required | Meaning |
| --- | --- | --- |
| `FARMOS_CAPTURE_PROVIDER` | to enable | only `http-json` is implemented |
| `FARMOS_CAPTURE_ENDPOINT` | to enable | must be HTTPS, except on loopback where the test receiver lives |
| `FARMOS_CAPTURE_MODEL` | no | recorded on the run so a reader knows which model proposed |
| `FARMOS_CAPTURE_CREDENTIAL_REF` | no | the **name** of a `FARMOS_CAPTURE_*` variable holding the token |
| `FARMOS_CAPTURE_TIMEOUT_MS` | no | bounded to 500–20000ms |

The database never stores a secret: it stores the *name* of the variable. A
`credentialRef` of `DATABASE_URL` is refused, so a database password cannot become a provider
token by being named in a payload. A named variable that is not set fails closed rather than
sending an unauthenticated request.

The instruction given to the provider is server-owned (`arkadia.farmos.ai-capture/1`), so a caller
cannot re-task the model by posting a different prompt.

## Authority

- Capture and review require `ops:write` plus `WRITE` access to the division.
- Reading requires `ops:read`; listings are scoped to the actor's organisation **and** to the
  divisions they may see. `access.ts::assertDivisionAccess` is org-blind for ADMIN and EXECUTIVE, so
  this service resolves the actor's organisation itself — the same shape `harvests`, `inventory` and
  `procurement` already use. Without it an administrator of another farm could capture into a
  division whose id they had learned.
- A capture may be bound to one of five declared subject types (`FACILITY`, `ANIMAL_GROUP`,
  `AQUACULTURE_UNIT`, `INVENTORY_ITEM`, `HARVEST_RECORD`). The subject must exist and must be in
  the same division, so an attachment cannot be a cross-tenant read dressed as a note.
- Every write carries an audit event in the same transaction: `ai_capture.run.request`,
  `ai_capture.suggestion.accept`, `ai_capture.suggestion.reject`, `knowledge_capture.record`.

## Tests

| Suite | Nodes | What it proves |
| --- | --- | --- |
| `tests/unit/ai-capture-proposal.test.ts` | 30 | resolution, the credential allowlist, HTTPS, traceability, unknown-is-not-zero, retry and never-throw semantics |
| `tests/atomicity/ai-capture.test.ts` | 22 | against PostgreSQL and a real `node:http` receiver: a proposal creates no record; accept/withdraw/acknowledge; rejection; double review; division and organisation boundaries; subject binding |
| `tests/acceptance/domain-coverage.test.ts` | — | domain 14 measures `PRESENT` from evidence, not from this document |

Five live negative controls are recorded in
[`evidence/pulse-59/`](evidence/pulse-59/run-controls.sh): a proposal may carry a value it declared
unknown; evidence need not be traceable; an unread value may be accepted unchanged; an unknown is
stored as `0`; the organisation boundary is removed. Each reddened exactly its intended nodes and
every file was restored byte-identically.

## What this does not claim

- **No external provider was contacted.** The transport is proven against a receiver this sandbox
  controls. A real model needs its own endpoint and credential, which is an operator configuration
  act — and until then the deployment honestly reports `PROVIDER_NOT_CONFIGURED`.
- **A capture is not an operational fact of another domain.** Confirming a suggestion writes a
  `KnowledgeCapture`; it does not create a `HarvestRecord`, a stock movement or a finance
  transaction. Those remain domain-owned writes with their own authority.
- **No acceptance, no deployment.** This is `IMPLEMENTED + TESTED` on a branch stacked on `#17`. It
  is not `DELIVERED`, not `ACCEPTED` and not `COMMISSIONED`.
