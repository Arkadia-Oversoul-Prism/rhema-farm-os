# Farm OS domain 11 — production and harvest records

Directive §D.3 item 11. Measured at `5aafa0ce` (base of this branch).

## The gap this closes

Before this change the repository could hold a harvest only as a *reconstruction*. The one place
the word appeared was `src/lib/historical-import.ts`, mapping `RECON_09_harvests_and_sales.csv`
into the import pipeline, so every harvest the system could represent had arrived from a
historical file. A harvest observed today had nowhere to go, and the production figures the
directive asks for could not be derived from primary records at all.

`HarvestRecord` is the missing primary-source record.

## What is recorded

| Field | Meaning |
| --- | --- |
| `divisionId` | the division that produced it; required, and the tenant boundary |
| `product` | what was harvested, in the operator's words |
| `harvestedAt` | when it happened; a future date is refused |
| `quantity` / `quantityUnit` / `quantityStatus` | the measurement, or its absence |
| `provenance` | `PRIMARY`, `RECONSTRUCTED`, `IMPORTED`, `DERIVED` |
| `verification` | `PENDING` on create; `VERIFIED` / `DISPUTED` only by human decision |
| `sourceRef` | the record a non-primary harvest was rebuilt from |
| `locationId`, `cycleId` | optional references, both constrained to the same division |

## The invariants, and why each one exists

**Unknown is not zero.** `quantity` is nullable and `quantityStatus` defaults to `UNKNOWN`. A
harvest that was observed but not weighed is stored with no quantity and reported in
`quantityUnknownCount`. Coercing it to `0` would leave the total unchanged while claiming a
measurement nobody took. `resolveQuantity` also refuses the two half-measures: a value with no
unit (`UNIT_REQUIRED`) and a unit with no value (`UNIT_WITHOUT_QUANTITY`).

**A reconstruction never becomes production.** `summariseHarvests` reports three separate
figures: `recordedByUnit` (everything, a ledger), `primaryByUnit` (primary, decided or not) and
`confirmedByUnit` (primary **and** human-confirmed). Only the last may be read as production. A
reconstructed harvest is recorded, is visible, and is never added to it.

**A claim about the past must name its source.** `PRIMARY` needs no `sourceRef`; the other three
provenance classes are refused without one (`SOURCE_REF_REQUIRED`). An un-referenced
reconstruction cannot be checked later without inventing its origin.

**Nothing is born confirmed.** `verification` is server-owned: `harvestInput` is `strict()`, so a
request carrying `verification`, `decidedById` or `recordedById` is rejected rather than ignored.
Confirmation is a separate, audited, human act (`harvest.verify` / `harvest.dispute`), and
confirming an already-confirmed harvest is a `409` rather than a silent second write.

**Tenancy is not division access.** `assertDivisionAccess` short-circuits for an administrator, so
an administrator of a *different* organisation would pass it. Every harvest read is additionally
scoped to the actor's own organisation, and a row outside it is a `404`: the caller must not
learn that it exists. Same organisation but the wrong division stays a `403`, which is this
repository's existing convention.

**A harvest cannot borrow another division's context.** A `locationId` or `cycleId` from another
division is a `400`; accepting one would attach a harvest to a production run the caller cannot
see.

## Surfaces

| Path | Method | Authority |
| --- | --- | --- |
| `/api/harvests` | `GET` | `ops:read`, division-scoped |
| `/api/harvests` | `POST` | `ops:write`, division `WRITE` |
| `/api/harvests/[id]` | `GET` | `ops:read`, division-scoped |
| `/api/harvests/[id]/decision` | `POST` | `ops:write`, division `WRITE`, evidence required |

`EXECUTIVE` and `MARKETING` hold no `ops:write`, so neither can record or decide a harvest.

## Tests

| Suite | Nodes | Command |
| --- | --- | --- |
| Unit (pure rules) | 8 | `node --import tsx --test tests/unit/harvest-records.test.ts` |
| Atomicity (real PostgreSQL) | 9 | `node --import tsx --test --test-concurrency=1 tests/atomicity/harvests.test.ts` |

Two live negative controls were run against the real modules, each planted at the definition and
reverted byte-identically (`sha256sum --check` -> `OK`):

| Control | Result |
| --- | --- |
| the unknown branch coerced toward zero | `1 failed / 7 passed`, exactly the unknown-not-zero node |
| the organisation predicate removed from `assertOwnOrganisation` | `1 failed / 8 passed`, exactly the cross-organisation node |

## What this does not claim

- **No yield, forecast or cost derivation.** Domain 13 (reporting and forecasting) still has no
  `Forecast` model; this record does not create one.
- **No attachment to equipment custody or sales orders.** A harvest is not yet consumable by
  domain 10 or domain 12.
- **No Arkadia One write.** Product-to-platform integration stays read-only until read-only
  acceptance is signed off; no adapter was extended here.
- **`IMPLEMENTED` + `TESTED`, not `ACCEPTED`.** No authorised identity has exercised the
  workflow with representative data (G7), nothing is deployed (G10), and the programme's
  CONTRACT-01/02 remain unratified.
