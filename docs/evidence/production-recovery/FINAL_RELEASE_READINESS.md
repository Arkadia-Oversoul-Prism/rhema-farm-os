# Final release readiness

Audit timestamp: 2026-12-24T21:44:01Z
Decision: **PRODUCTION MIGRATION IS NOT SAFE TO AUTHORIZE YET — BLOCKED**

## 1. Acceptance matrix

| # | Acceptance criterion | Status | Evidence / reason |
|---|---|---|---|
| 1 | Current production deployment identified by exact commit SHA | **PASS (high confidence)** | `origin/main` = `d712da0983fbcf88e57458b9152c377129ddd235`; Vercel production status success at 2026-12-24T21:30:27Z with deployment target `4eBe…`; production alias health/auth/archive routes healthy. Vercel alias-to-deployment API binding unavailable without token. |
| 2 | Actual Neon production database confirmed | **BLOCKED** | Neon API requires credentials (`401`); no production DB credential; Vercel env not readable. Workspace DB is a different project/branch/database (`rapid-frog-85680350` / `br-purple-violet-bhefh1sv` / `personal_writer`). |
| 3 | Every migration reconciled against repository | **BLOCKED (live)** | Repository chain has 5 migrations; task reports production has only 2. The missing set is exactly 3. Disposable two-migration baseline reproduces the reported 45-table state; live `_prisma_migrations` could not be read. |
| 4 | Missing archive schema explained precisely | **PASS** | Missing migrations 3–5 and their exact objects are identified; baseline queries return `P2021` for archive tables and `P2022` for `AquacultureIncident.cohortId`. |
| 5 | Auth.js and Prisma errors attributed to deployments where possible | **BLOCKED (partial)** | Prisma error is confirmed to be migration 3 missing and is active. Auth.js `MissingSecret` is not reproducible on current production; exact deployment cannot be attributed without Vercel logs/deployment API. |
| 6 | Backup and recovery readiness evidenced | **BLOCKED** | Successful encrypted backup run at 2026-12-24T08:55Z (`rhema-farm-os-postgres-20261224T085628Z.tar.gz.age`), but no independent Dropbox object verification, no tested restore of that object, and no Neon restore-point/PITR evidence. |
| 7 | Migration procedure tested against a disposable database | **PASS** | Two-migration baseline → apply 3 missing migrations in order → 5 migration rows, 53 tables, existing rows preserved, schema diff zero, E2E 15/15. |
| 8 | Proposed production commands exact and reviewed | **PASS** | See `PRODUCTION_EXECUTION_PLAN.md`; no production command was run. |
| 9 | Archive import safeguards verified | **PASS (with residual risk)** | Checksum, required 13 files, 19-column/79-record checks, source locators/hash, redaction, duplicate overlap rejection, serializable transactions, audit, ADMIN approval/execution, `ops:read` archive access, no promotion/operational writes. Residual risk: source-row hash is computed over the original row, including redacted fields. |
| 10 | No production mutations occurred | **PASS** | No production SQL, migration, import, deployment, env change, or merge was executed. |

## 2. Overall decision

**BLOCKED.**

The code and migration chain agree with each other, and the migration procedure succeeds
on a representative disposable baseline. However, the actual production database identity
and migration ledger are not independently verified, and backup/restore readiness is not
proven. Authorizing a production migration now would rely on the task-reported schema
state rather than a live preflight.

Do not treat the successful Vercel deployment as a successful production release. The
application code is ahead of the database by three migrations.

## 3. Outstanding risks

1. **Production identity risk:** The live Vercel runtime may not point to
   `round-mud-13038938` / `br-hidden-pine-amipdgav` / `rhema_farm_os`. The preflight must
   verify this from inside production.
2. **Live migration-state risk:** The actual `_prisma_migrations` rows may include a
   failed or partially applied migration not reflected in the reported two-row summary.
3. **Backup/recovery risk:** The latest logical backup is approximately 13 hours old and
   has not been restore-tested; no Neon restore point is verified.
4. **Lock/index risk:** Non-concurrent index creation on `AquacultureIncident` and
   `MortalityRecord`, plus FK validation, may briefly lock or scan populated tables.
   Production row counts are unknown.
5. **Runtime-role risk:** The production migration role and runtime role privileges are
   not observable. The migration credential must not be used as the runtime credential.
6. **Auth attribution risk:** The exact deployment that produced `MissingSecret` is
   unknown; preview and production environment scopes may differ.
7. **Archive privacy residual:** Redacted records still carry a SHA-256 hash computed
   over the original source row. It is not plaintext loan information, but low-entropy
   personal-finance values could in principle be tested against a known hash. This should
   be reviewed before the archive is broadly exposed.
8. **Authenticated smoke risk:** No authenticated production session was available, so
   the post-login aquaculture and archive paths were not observed against the live
   database.

## 4. Exact next action

Authorize a human release operator with read-only Neon/Vercel access to run the preflight
in `PRODUCTION_EXECUTION_PLAN.md` and provide the resulting redacted evidence:

1. `current_database()` = `rhema_farm_os`, expected Neon project/branch.
2. Actual `_prisma_migrations` rows and failure/rollback columns.
3. Exact public table count and absence/presence of the archive/operations objects.
4. Migration-role privileges.
5. A fresh successful encrypted backup plus a verified Neon restore point/branch.
6. A restore test of the latest logical backup into a disposable database.

Only after those checks pass should a production migration be authorized. The migration
commands are ready, but they are not authorized by this audit.

## 5. Validation executed during this audit

All commands below were local or disposable and used no production credential.

| Command | Result |
|---|---|
| `npx prisma validate` | schema valid |
| `npx prisma migrate diff --from-url <disposable migrated DB> --to-schema-datamodel prisma/schema.prisma --exit-code` | exit 0, `No difference detected` |
| `npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url <disposable shadow> --exit-code` | exit 0, `No difference detected` |
| Disposable two-migration baseline + `npx prisma migrate status` | three pending migrations exactly |
| Disposable baseline + `npx prisma migrate deploy` | three missing migrations applied; row counts preserved; 53 tables |
| Deliberate failing migration probe | `P3018`; `TxProbe` rolled back; failed migration row recorded |
| `npm run build` | exit 0 |
| `npm run typecheck` | exit 0 |
| `npm run test:unit` | 39 passed, 0 failed |
| `npm run test:atomic` (disposable DB) | 44 passed, 0 failed |
| `npm run test:e2e` (disposable migrated DB) | 15 passed, 0 failed |
| `npm run test:backup` | 14 passed, 0 failed |
| `git diff --check` | exit 0 |
| Secret scan of evidence docs | no connection strings, tokens, or credentials found |

The complete E2E set includes the aquaculture operations workflow and the governed
historical import/archive workflow. No production database or deployment was used.

## 6. Production mutation statement

- Production was **not** modified.
- No migration was executed against production.
- No historical archive package was previewed, approved, or executed.
- No historical records were imported.
- No deployment, rollback, alias promotion, or environment-variable change was made.
- No secret, token, production connection string, or credential was printed or committed.
