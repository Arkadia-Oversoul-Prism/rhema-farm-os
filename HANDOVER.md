# Handover — Rhema Farm OS MVP

Status: implementation complete, pushed to the canonical repository on a dedicated branch, and
verified by CI. **Not merged into `main` and not deployed.**

## 1. Repository and revision

| Item | Value |
| --- | --- |
| Canonical remote | `https://github.com/Arkadia-Oversoul-Prism/rhema-farm-os.git` (private) |
| Local working tree | `/workspace/project/rhema-farm-os` |
| Delivered branch | `feat/rhema-farm-os-mvp` |
| Pull request | #1 |
| Foundation commit | `ca20119a3c23ba87acca1115d2b35a9c727e1c22` |
| Handover commit | `f1f4f2a` |
| Remediation commits | `b240b24`, `6e427c9`, `80e1622` (first pass) |
| Current head and CI | see PR #1; each pass records its CI run |
| Starting point | Empty directory; the repository later received the contract document on `main` |

The available credential could not create an organisation repository
(`Resource not accessible by integration (createRepository)`; the token is not an organisation
member), so no personal-account workaround or differently named repository was used. An
organisation owner created the private repository on 2026-12-12 with the contract document on
`main`.

The implementation branch was rebased onto that history by a merge commit (not a rewrite), so
`RHEMA-FARM-OS-MVP-001.md` is preserved, and the branch was pushed. CI run `48914333657`
completed successfully: typecheck, build, unit tests and end-to-end tests all passed on
PostgreSQL 16.

## 2. Engineering hours

The runtime does not expose a reliable wall-clock meter for this session, so no hours figure is
claimed. This session performed repository inspection, schema and service design, ~40 API routes,
12 pages, tests, CI, backup scripts and a recovery drill. Treat the 90-hour allocation as the
planning boundary it is; do not infer a burn rate from an unmeasured session.

## 3. Implemented functionality

- Organisation, divisions, locations, accounts, division access grants
- Daily reports with optional photo/PDF evidence, retrieval and management review
- Rabbitry: rabbits, breeds, sex/status, ownership, parentage, breeding events, litters, group stock
- Aquaculture: units, cycles, cohorts, water/pump observations, mortality, incidents and resolution
- Canine: dogs, owner/custodian, parentage, health events, litters, reservations through orders
- Feed: ingredients, stock receipts/adjustments, restricted recipes, batches, consumption, output,
  bag count, quality inspection, finished stock, stock movements
- Sales: customers, products, order lifecycle, payments, deliveries, fulfilment, cancellation
- Finance: business/personal accounts, categories, income/expense register, verification, reversal
- Assets: owner type, owner name, custodian, use authority, evidence, verification status
- Management summary: divisions, animal and fish stock, open incidents, low ingredients, finished
  stock, open orders, outstanding balances, recorded income/expense, unreviewed reports, tasks,
  pending asset verification, recent audit events
- Audit events for material changes

## 4. Database

- PostgreSQL; migrations: `20261212000000_init` and `20261212010000_stock_movement_division`
  (nullable `StockMovement.divisionId`, index and foreign key; non-destructive)
- 45 tables, all used by a defined workflow
- Verified on PostgreSQL 17 locally; CI pins PostgreSQL 16
- `prisma migrate deploy` applies cleanly; `prisma migrate reset` is used only by the test harness

## 5. Authentication and permissions

- NextAuth v5 credentials provider; Argon2id hashes; eight-hour JWT sessions
- `ADMIN`, `EXECUTIVE`, `OPERATIONS_MANAGER`, `MARKETING`
- Per-user `canAccessRecipes` and `canAccessFinance` flags
- Every API route resolves the actor from the database, checks the capability, then checks
  division access; page access redirects unauthenticated visitors to `/login`
- Recipes are omitted from batch responses for unauthorised users
- Media downloads require authentication and division access

## 6. Acceptance tests and results

Executed from the committed tree with `npm test` (build + unit + end-to-end):

```
test:unit  5 passed, 0 failed
test:e2e  10 passed, 0 failed
```

| Test | Result |
| --- | --- |
| A. Rabbit sale: register → available → order → payment → delivery → stock + ledger | pass |
| B. Feed batch: ingredients → stock → batch → consumption → output → sale → restricted recipes | pass |
| C. Fish cohort: cycle → cohort → observation → mortality → incident → resolution → sale | pass |
| D. Dog record: register → ownership → health → parentage → litter → reservation | pass |
| E. Daily report: sign in → submit → attach evidence → management retrieval and review | pass |
| F. Permissions: recipe, finance, unassigned division, account list, anonymous API | pass |
| G. Ownership: church stays church, unknown stays pending, individual verified, no cross-division access | pass |
| H. Financial integrity: validation, attribution, verification note, reversal, double-reversal rejected | pass |
| I. Pages render for the operations manager and management; unauthorised finance redirects | pass |

The end-to-end suite starts the production build against a disposable PostgreSQL database,
signs in through the real NextAuth credentials flow, and asserts HTTP status codes and data.

## 7. Mobile usability findings

- Five primary destinations only: Home, Operations, Sales, Finance, Records; settings is secondary
  and visible only to the administrator.
- Home answers "what needs attention" before showing figures: open incidents, outstanding balances
  and unresolved report notes come first.
- Daily report accepts a single free-text field; every other field is optional, division and date
  are prefilled, and a photograph can be attached from the same form.
- Long forms are collapsed behind `<details>` so a page opens with the task list, not a wall of inputs.
- Inputs are 16px with 46px minimum buttons to avoid mobile zoom and mistaps.
- Tables scroll inside their own container; the page itself does not scroll horizontally.
- All forms work without client JavaScript because they post to server actions.

Not yet validated with Praise on a physical phone. That remains the decisive usability test.

## 8. Backup and recovery evidence

A backup is one set containing the PostgreSQL dump, the `MEDIA_ROOT` archive, metadata and
SHA-256 checksums. `npm run test:backup` (2026-12-12) passed 14 scenarios against disposable
databases:

- backup set contains the dump, media archive, metadata and checksums
- restore reproduces the media rows and identical media bytes
- rejection of: missing media archive, invalid media checksum, missing dump, corrupt dump with a
  matching checksum, missing checksum file, wrong target confirmation, automated restore without
  the non-production flag
- each rejection left the target database untouched (marker row and zero restored media)
- archive path/type attacks (absolute path, traversal, symlink) and a media byte-count mismatch
  are rejected before extraction or restore
- a forced media-swap failure rolls the database back and preserves the original media

`restore.sh` verifies all components before running `pg_restore`, prints only host/database, and
restricts automated restores to disposable database names. Backups must be stored encrypted and
off the application server. The scripts are not yet scheduled.

## 9. Known defects and limitations

- No self-service password reset or account recovery; the administrator resets out of band.
- Media is local-filesystem only; multi-instance deployment needs object storage.
- Finance summaries are recorded figures, not audited accounts, and do not claim profit.
- Feed recipes record versions but there is no version comparison UI.
- No pagination beyond fixed limits; acceptable for the current volume.
- Stock movements recorded before the division column existed are treated as organisation-wide;
  new receipts, batch consumption and sales are attributed to a division.
- The UI has not been exercised on a real handset or with real farm data.

## 10. Business data still requiring verification

- Opening rabbit, fish, dog and feed stock counts (enter as reported, then reconcile physically).
- Ownership of church land and premises, and of Betty, Zoey, Larry and other dogs.
- Whether Mommy's fish operation is ever included; it is deliberately a separate division with no
  access for Praise.
- Bag weights, recipe quantities, machine capacity, production costs and shelf-life.
- Customer phone numbers must be entered deliberately; no contacts were imported.

## 11. Deployment steps (require separate authorisation)

1. Review and merge PR #1 into `main` (human authorisation required).
2. Provision PostgreSQL 16 and a Node.js host; set `DATABASE_URL`, a 32+ byte `AUTH_SECRET`,
   `AUTH_URL`, `AUTH_TRUST_HOST=true`, a persistent `MEDIA_ROOT`.
3. `npm ci && npm run db:deploy && npm run db:seed && npm run build && npm start`.
4. Serve over HTTPS; restrict database network access.
5. Schedule `scripts/backup.sh` (database and media); copy sets off the server; test a restore.
6. Rotate the seed passwords after onboarding.
7. Confirm CI (`validate.yml`) is green on the pushed commit.

## 12. Remaining before operational acceptance

- Review and merge PR #1 after human review.
- Replace seed credentials with real onboarding for Prestige and Praise.
- Complete a physical stock reconciliation and record it as an explicit adjustment.
- Verify asset ownership records with management.
- Test Praise's workflow on his actual phone and simplify anything that costs extra taps.
- Schedule and monitor backups; record one successful restore in the operations log.

## 13. Short guide for Praise

1. Open the site on your phone and sign in with the email and password Prestige gave you.
2. The home screen shows your divisions, anything unresolved, money still owed, and follow-ups.
3. To report the day: tap **Record today's work**, choose the division, type what you did, add a
   photo if it helps, then submit. Leave anything you are unsure about blank.
4. To record a rabbit, dog, fish check or feed batch: tap **Operations**, then the section, then
   the small form under the list.
5. To sell something: tap **Sales**, choose the customer and item, save the order, then record the
   payment and mark the delivery as delivered.
6. If water or power fails, record it under **Operations → Aquaculture → Report an incident**. It
   stays on the home screen until someone writes what was done to fix it.

## 13. PR #1 remediation (2026-12-12)

Four review findings were corrected on the same branch. No merge or deployment occurred.

- **Backup completeness.** `scripts/backup.sh` now produces one set with `database.dump`,
  `media.tar.gz`, `metadata.json` and `checksums.sha256`; it fails and removes a partial set if
  either the dump or the media archive fails. `scripts/restore.sh` verifies every checksum, the
  metadata format, the dump's readability and the media archive before any destructive command,
  restores the database in a single transaction, and restores the media directory with the old
  one kept aside. Both scripts require matching PostgreSQL client/server major versions and fail
  closed otherwise.
- **Restore guardrails.** Missing components, missing or mismatched checksums, corrupt dumps,
  a wrong typed target confirmation and an automated restore without `RESTORE_ALLOW_NON_PROD=1`
  are all rejected before `pg_restore` runs. Automated restores are limited to database names
  ending in `_test`, `_restore`, `_scratch` or `_drill`. Passwords are never printed.
- **Atomic audit.** `withAudit` runs the business mutation and its audit insert in one Prisma
  transaction, and existing serializable transactions now insert the audit before returning.
  Covered operations: finance category/transaction/review/reversal; daily report submit/review,
  task create/complete; asset create/update/verify/agreement; supplier, ingredient, ingredient
  stock, recipe, batch create/complete; customer, product, order, payment, fulfilment, delivery,
  cancellation; animal create/update/health/movement/breeding/litter/group; aquaculture unit,
  cycle, cohort, observation, mortality, incident open/update; division, location, user and
  division-access changes; media upload (file removed if the transaction fails).
- **Feed division access.** `listIngredients`, `listFinishedGoods`, `listStockMovements` and
  `listSuppliers` enforce division access server-side. Ingredient balances are computed only
  from visible movements; movements without a division are resolved through their finished
  good, so indirect records cannot leak another division. Organisation-wide suppliers and unused
  ingredient master data stay visible. Stock receipts, batch consumption and sales now record
  their division.

Evidence: `npm test` locally passed 5 unit, 6 atomicity, 11 end-to-end and 9 backup scenarios.
CI run `48918631433` passed typecheck, build, unit, atomicity, end-to-end and backup steps on
PostgreSQL 16. The three commits exist because two CI-only portability fixes followed the
remediation commit; history was not amended or force-pushed.

## 14. Final integrity pass (2026-12-12)

The second review identified four recovery and verification gaps. All were corrected on the same
branch; no merge or deployment occurred.

- **Combined restore recovery.** `restore.sh` snapshots the target database with `pg_dump`
  before restoring, restores the database in one transaction, stages the media, then swaps the
  directories. If the media swap fails, the database is rolled back from the snapshot and the
  previous media is restored. The regression test forces the swap to fail with a read-only parent
  directory and verifies the marker row and original media both survive.
- **Archive path safety.** Before extraction, every entry must be a flat name under `./`; absolute
  paths, `..` components, symlinks, hard links and special files are rejected. Extraction uses
  `--no-same-owner --no-same-permissions`. Three malicious-archive tests cover absolute,
  traversal and symlink entries and assert nothing is written outside staging.
- **Media byte verification.** Metadata now records the sum of file bytes, and restore verifies
  both the file count and the byte total. A tampered metadata byte count is rejected.
- **Audit coverage inventory.** `docs/audit-inventory.md` lists all 45 service-layer mutation
  functions with entity, transaction boundary, audit action and rollback behaviour.
  `tests/unit/audit-coverage.test.ts` enforces: no direct `prisma` writes in services, every
  writing function has a transaction-bound audit event, no audit call runs outside a transaction,
  and the 44-action inventory is unchanged. It found one real gap: `resolveBreed` wrote a breed
  before the animal transaction; it now runs inside the audited transaction.

Evidence: `npm test` locally passed 9 unit, 6 atomicity, 11 end-to-end and 14 backup scenarios
(40 total). No merge, deployment, production data change or scope expansion occurred.
