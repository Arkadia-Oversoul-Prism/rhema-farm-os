# Farm OS domain 9 — workforce and operational responsibilities

State: `IMPLEMENTED` / `TESTED` on a branch. Not merged, not accepted, not deployed.

## Why this domain was the gap

The executable domain contract (`tests/acceptance/domain-contract.ts`) measured the farm at
14 `PRESENT` / 1 `PARTIAL` / 0 `ABSENT`. The one remaining `PARTIAL` was domain 9, and its recorded
gap was specific:

> No shifts, roster, competencies or training records; access grants and tasks only

`Shift` did not exist in `prisma/schema.prisma` and no route under `src/app/api` served a roster.
The measurement was re-derived at the queue top `68eebc5` before any work, not carried forward.

## What was built

| Surface | Path |
| --- | --- |
| Honesty rules (pure) | `src/lib/workforce-rules.ts` |
| Service | `src/lib/services/workforce.ts` |
| Routes | `src/app/api/shifts`, `shifts/[id]`, `shifts/[id]/publish`, `shifts/[id]/cancel`, `shifts/[id]/assignments`, `shifts/[id]/assignments/respond`, `roster`, `competencies`, `competencies/[id]/assess`, `training-records`, `responsibilities` |
| Migration | `prisma/migrations/20270104120000_workforce_and_responsibilities` |

Models: `Shift`, `ShiftAssignment`, `ShiftCompetencyRequirement`, `Competency`, `WorkerCompetency`,
`TrainingRecord`, `OperationalResponsibility`.

## The properties that are enforced rather than documented

1. **An invitation is not cover.** Only `CONFIRMED` and `COMPLETED` assignments count toward a
   roster. `INVITED`, `DECLINED` and `NO_SHOW` are absences, so they can never be summed as staffing.
2. **Unknown is not zero.** A shift whose `requiredHeadcount` was never recorded reports coverage
   `UNKNOWN` with `required: null` and `shortfall: null`. It is not `FILLED` (which would invent a
   requirement) and not `UNFILLED` (which would invent a shortfall). An explicit `0` is a real
   statement and reports `FILLED`.
3. **A claim of competence is not competence.** A `WorkerCompetency` in state `CLAIMED` never
   satisfies a requirement. Only a live `ASSESSED` holding does, and a lapse is decided at read time,
   so an assessment that expired yesterday cannot be read as current.
4. **Training is recorded, never awarded.** A `COMPLETED` training record does not create or upgrade a
   `WorkerCompetency`. Attending a course is not being judged competent. A completed record needs the
   date it completed, and an incomplete one must not carry one.
5. **Grading is a report, not a refusal.** `assignShift` returns the competence grade and does not
   branch on the verdict. A farm may deliberately roster a trainee; refusing would make that
   impossible while hiding the fact that competence was never verified.
6. **A recorded responsibility grants no authority.** `src/lib/access.ts`, `src/lib/permissions.ts`
   and `src/lib/session.ts` never mention a responsibility, and a test asserts that. Capability
   remains role + flags + `DivisionAccess`.

## The authority constraint

The directive requires that the Chief of Operations' responsibilities are not restricted to one
division. Two things make that true here:

- `OperationalResponsibility.scope` has an `ORGANISATION` member, and an organisation-scoped row
  carries `divisionId = null`, so a cross-division remit is expressible.
- The schema has **no** uniqueness on `userId`, so one person may hold several responsibilities in
  several divisions. Accountability is not exclusive.
- Recording a responsibility changes no access decision, so it can neither extend nor narrow the role.

A test drives the live service to confirm that holding an organisation-scoped responsibility does not
let the holder create a shift they could not otherwise create.

## Authorisation summary

| Act | Requirement |
| --- | --- |
| Read shifts, roster, competencies, training, responsibilities | `ops:read` + READ on the division |
| Create / publish / cancel a shift, assign a person, record training | `ops:write` + WRITE on the division |
| Answer your own shift invitation | authenticated assignee only — deliberately not `ops:write` |
| Define a division competency, assess a division competency | MANAGE on that division |
| Define / assess an organisation-wide competency, record a responsibility | `user:manage` |

A division outside the actor's organisation is reported as absent (`Division not found.`), so the
refusal cannot be used to probe which division ids exist elsewhere. A person in another organisation
is likewise `Person not found.`

## Evidence

Measured on a disposable PostgreSQL 17 container at the branch head:

| Suite | Baseline at `68eebc5` | With this change |
| --- | --- | --- |
| unit | 271 | **279** |
| acceptance | 24 | **29** |
| atomicity | 182 | **192** |
| e2e | 16 | **17** |

Every route appears in the production build output (`npm run build`), and the e2e suite exercises the
roster over real HTTP: invitation → assessment → grade, plus the unstated-headcount shift reporting
`UNKNOWN`.

Negative control: two defects were planted at the definition in `workforce-rules.ts` — `INVITED`
added to the cover states, and a null requirement read as `FILLED`. Exactly two unit nodes and three
atomicity nodes reddened; the file was restored byte-identically
(`sha256 d9d49abe48482f1bafaa8254c4dc867ae5c6f7f16a14870d73e3f9b0d3f9621e`) and the suites returned
green.

## What this does not claim

- No merge, no deployment, no production data touched.
- Domain 9 is `PRESENT` in the executable contract, which means the declared evidence resolves. It is
  not an accepted capability: G7 (operational acceptance with authorised identities and
  representative data), G8, G9 and G10 remain open for Farm OS.
- The workforce UI is not built. These are API and domain surfaces; a roster screen is separate work.
- The migration was applied to a disposable test database only. Production migration is a separate,
  authorised act.
