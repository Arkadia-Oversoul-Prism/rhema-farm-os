# Pulse 96 — Farm OS `main` is red because a merge dropped a tenant-scoping helper

**Programme:** Arkadia Ecosystem Integration Programme (`ARK-ECOSYSTEM-001`)
**Pulse:** 96
**Deliverable:** Farm OS (Deliverable 3) — broken build pipeline
**Repository:** `Arkadia-Oversoul-Prism/rhema-farm-os`
**Base SHA:** `8c6c6ac8bdc12fde404cd7c346ca11f01934f3ef` (`main`, PR #23 merge)

---

## 1. What was observed, before anything was changed

Both required checks on `main` are `failure` at `8c6c6ac`:

| Check | Run | First failing step |
| --- | --- | --- |
| `validate` | `53099316515` | `npm run typecheck` |
| `validate-and-test` (Rhema Farm OS CI) | `53099316550` | `npm run typecheck` |

`npm run typecheck` on a clean clone of `main` produces exactly six errors, reproduced
locally and matching the CI log line for line:

```
src/lib/services/assets.ts(192,63): error TS2304: Cannot find name 'withOrgWideRows'.
src/lib/services/summary.ts(4,67): error TS2305: Module '"../access"' has no exported member 'withOrgWideRows'.
tests/atomicity/record-ownership.test.ts(75,3): error TS2741: Property 'orgId' is missing ... required in type 'Actor'.
tests/atomicity/record-ownership.test.ts(76,3): error TS2741: Property 'orgId' is missing ... required in type 'Actor'.
tests/unit/record-ownership.test.ts(22,3): error TS2322: ... 'orgId' is incompatible ... 'string | undefined' is not assignable to 'string'.
```

Because `typecheck` is the **fifth** step of `validate` and the second of `ci`, every later
step — build, unit, acceptance, atomic, e2e, backup — was **skipped, not passed**. A red
pipeline that fails at step five tells you nothing about steps six to eleven.

## 2. Root cause: a merge invented a state present in neither parent

`withOrgWideRows` was introduced by `583b880` ("the actor's organisation is part of its
identity") and re-established by `4a37927` on the compose branch. Presence by revision:

| Revision | `src/lib/access.ts` defines `withOrgWideRows` |
| --- | --- |
| `583b880` | **yes** |
| `1a0c2ea` (main lineage) | no |
| `4a37927` (compose resolution) | **yes** |
| `1f299d5` (compose tip = 2nd parent of the #23 merge) | **yes** |
| `f267ebc` (1st parent of the #23 merge, `main`) | no |
| `4f8c228` ("Merge branch 'main' into compose/farm-queue-01") | **no** |
| `8c6c6ac` (`main`) | **no** |

`4f8c228` took `access.ts` from `main` and the two *callers* from the compose branch. The
result — a call site with no import and no definition — existed in neither parent. This is
the hybrid-resolution signature: some tokens from parent 1, some from parent 2, never
recompiled.

It is not cosmetic. The two callers are tenant scoping:

* `summary.ts` builds `operationalSummary`'s division predicate from `withOrgWideRows(ids)`;
* `assets.ts` stamps and scopes asset rows with it.

Measured consequence on `main` (`npm run test:atomic`, 147/149):

```
✖ the operational summary counts this organisation's divisions only
✖ the operations manager still records an asset in a division it works in
```

Both pass on the repaired tree (149/149). A missing export is a compile error; the
behaviour underneath it is an organisation-scoped read that stopped working.

## 3. Three further red steps that the typecheck failure was hiding

### 3.1 `tests/unit/destructive-database-paths.test.ts` — the guard's user list had drifted

`main`: 238/242 with the CI-shaped environment (`DATABASE_URL` set).

| Failing node | Cause |
| --- | --- |
| `every database-writing file ... routed through the shared guard` | `tests/atomicity/record-ownership.test.ts` built `prisma migrate reset` itself |
| `no caller builds the destructive reset argv itself` | same file, same argv |
| `the guard is actually used by the write paths that exist` | pinned list held 8 files; the tree has 14 |

The first two are repaired by restoring the compose branch's `record-ownership.test.ts`,
which routes through `resetTestDatabase`. The third is a hand-maintained list that five
domain PRs outgrew: `ai-capture`, `harvests`, `inventory`, `org-isolation`, `procurement`
all correctly adopted the guard and the pin was never moved. The list is now the measured
set.

### 3.2 `a missing URL is refused rather than defaulted` — an environment-dependent assertion

`assertSafeDatabaseUrl(raw = process.env.DATABASE_URL, env = process.env)` **does** default
to the ambient variable; that is its documented contract. The test called it with
`undefined` and an empty env object, so the default parameter still read
`process.env.DATABASE_URL`. The assertion therefore held only when the ambient URL was
itself refused — which is why it passed in this sandbox (a foreign `personal_writer` URL is
injected) and would fail in `validate.yml`, where `DATABASE_URL` names a permitted local
database.

The test now deletes `process.env.DATABASE_URL` for the duration of the assertion and
restores it. The property is real: with no ambient URL, `assertSafeDatabaseUrl(undefined, {})`
raises `UnsafeDatabaseError` (verified directly). The implementation was **not** changed —
narrowing the default would change runtime behaviour, not a test.

### 3.3 `npm run test:e2e` — two merged fixes that never reached `main`

`validate` runs `test:e2e` after `test:atomic`. On the repaired tree it reported:

```
403 !== 201   tests/e2e/workflows.test.mjs:82
403 !== 201   tests/e2e/workflows.test.mjs:130
```

`#22` made `resolveRecordDivision` refuse a division-less record for a non-org-wide actor;
the e2e suite predates that rule and created products and ingredient stock with no
`divisionId` as the Chief of Operations. `ea7d10c` ("the end-to-end suite names the division
its records belong to", merged as PR #24) repairs exactly this, adds node O pinning the rule
in both polarities, and is **not an ancestor of `main`**.

The same is true of PR #25, #26 and #27. They were merged with non-`main` bases:

| PR | Merged | Base | On `main`? |
| --- | --- | --- | --- |
| #24 | 2027-01-01T06:15:50Z | `compose/farm-queue-01` | **no** |
| #25 | 06:16:31Z | `fix/farmos-e2e-record-division-01` | **no** |
| #26 | 06:16:48Z | `feat/farmos-canine-operations-01` | **no** |
| #27 | 06:17:03Z | `feat/farmos-reporting-forecasting` | **no** |

`main..origin/compose/farm-queue-01` is `c6ea0b1` + `ea7d10c`. Four PRs recorded as merged
are absent from the default branch. This pulse carries **only** `ea7d10c`, because it is a
test-side repair of an existing red step. #25/#26/#27 are three product domains and are
recorded as a blocker for a compose PR under human authority, not smuggled into a pipeline
repair.

## 4. What was changed

| File | Change | Why |
| --- | --- | --- |
| `src/lib/access.ts` | restore `withOrgWideRows` | loss restoration from `1f299d5` |
| `src/lib/services/assets.ts` | restore the multi-line import | loss restoration from `1f299d5` |
| `tests/atomicity/record-ownership.test.ts` | restore `resetTestDatabase` route + `orgId` fixtures | loss restoration from `1f299d5` |
| `tests/unit/record-ownership.test.ts` | restore `orgId` in the actor factory | loss restoration from `1f299d5` |
| `tests/unit/destructive-database-paths.test.ts` | guard-user list = measured set | pin had drifted |
| `tests/unit/database-safety.test.ts` | delete the ambient URL for the "missing" assertion | environment-dependent assertion |
| `tests/e2e/workflows.test.mjs` | restore `ea7d10c` | merged, never on `main` |

Four of the seven are byte-identical to `1f299d5` — the merge's own discarded parent — so
they are *loss restoration*, mechanically determined, and carry no design decision.

## 5. Measured result

| Step | `main` `8c6c6ac` | branch |
| --- | --- | --- |
| `npm run typecheck` | **6 errors** | **0 errors** |
| `npm run build` | not reached | **Compiled successfully** |
| `npm run test:unit` | 238 / 242 (4 fail) | **242 / 242** |
| `npm run test:acceptance` | 24 / 24 | **24 / 24** |
| `npm run test:atomic` | 147 / 149 (2 fail) | **149 / 149** |
| `npm run test:e2e` | 0 / 15 (server never booted) | **16 / 16** |
| `npm run test:backup` | not reached | **14 / 14** |

Measured with `DATABASE_URL` exported, as `validate.yml` exports it, against a disposable
`postgres:17` container; `pg_dump` 17 matches the server major. Raw output:
`validate-chain.txt`.

`main`'s e2e result is not a 15-failure assertion set: the harness could not start the
application at all (`health endpoint reports ready` timed out after 60 s), so all fifteen
nodes failed at setup. Only after the typecheck repair does the suite execute.

## 6. What this does not do

* **No merge, no deployment, no data mutation, no credential change, no acceptance.** The
  changes are on a branch; a human merges.
* **`validate` is not claimed green in CI.** It is green locally on the composed tree. CI is
  the authority for CI, and its result is read after the push.
* **#25/#26/#27 remain absent from `main`.** Farm OS domains 5, 13 and 9 are merged
  somewhere that is not the default branch. That is recorded, not repaired here.
* **No gate is closed.** G5 stays UNKNOWN until CI reports at this head; G6/G7/G8/G9/G10 are
  untouched. A green pipeline is a pipeline, not an accepted product.
