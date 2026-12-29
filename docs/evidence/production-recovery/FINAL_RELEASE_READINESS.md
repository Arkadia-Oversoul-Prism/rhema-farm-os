# Final release readiness

Audit timestamp: 2026-12-24T22:12:00Z
Decision: **PRODUCTION MIGRATION IS NOT SAFE TO AUTHORIZE YET — BLOCKED ON RESTORE VERIFICATION AND ROLE SEPARATION**

## 1. Acceptance matrix

| # | Acceptance criterion | Status | Evidence / reason |
|---|---|---|---|
| 1 | Current production deployment identified by exact commit SHA | **PASS (high confidence)** | `origin/main` = `d712da0983fbcf88e57458b9152c377129ddd235`; Vercel production status success at 2026-12-24T21:30:27Z with deployment target `4eBe…`; production alias health/auth/archive routes healthy. Vercel alias-to-deployment API binding unavailable without token. |
| 2 | Actual Neon production database confirmed | **PASS** | Read-only Actions preflight run `51675803823`: `rhema_farm_os`, role `rhema_prod`, project `round-mud-13038938`, branch `br-hidden-pine-amipdgav`, endpoint `ep-sweet-cloud-amgue69a`. Both backup and production credentials resolved to the same target. |
| 3 | Every migration reconciled against repository | **PASS (live)** | Read-only preflight read `_prisma_migrations`: exactly `20261212000000_init` and `20261212010000_stock_movement_division`, both finished, none rolled back. Live schema has 45 public tables and all eight migration 3–5 objects are absent. |
| 4 | Missing archive schema explained precisely | **PASS** | Missing migrations 3–5 and their exact objects are identified; baseline queries return `P2021` for archive tables and `P2022` for `AquacultureIncident.cohortId`. |
| 5 | Auth.js and Prisma errors attributed to deployments where possible | **BLOCKED (partial)** | Prisma error is confirmed to be migration 3 missing and is active. Auth.js `MissingSecret` is not reproducible on current production; exact deployment cannot be attributed without Vercel logs/deployment API. |
| 6 | Backup and recovery readiness evidenced | **BLOCKED** | Fresh backup run `51675155351` succeeded and object `rhema-farm-os-postgres-20261224T220523Z.tar.gz.age` was downloaded (25,003 bytes; SHA-256 `edac47df…`). Restore drill `51676100696` and identity probe `51678074572` stopped because no age private identity is configured; no restore has been tested and no Neon restore-point/PITR evidence exists. |
| 7 | Migration procedure tested against a disposable database | **PASS** | Two-migration baseline → apply 3 missing migrations in order → 5 migration rows, 53 tables, existing rows preserved, schema diff zero, E2E 15/15. |
| 8 | Proposed production commands exact and reviewed | **PASS** | See `PRODUCTION_EXECUTION_PLAN.md`; no production command was run. |
| 9 | Archive import safeguards verified | **PASS (with residual risk)** | Checksum, required 13 files, 19-column/79-record checks, source locators/hash, redaction, duplicate overlap rejection, serializable transactions, audit, ADMIN approval/execution, `ops:read` archive access, no promotion/operational writes. Residual risk: source-row hash is computed over the original row, including redacted fields. |
| 10 | No production mutations occurred | **PASS** | No production SQL, migration, import, deployment, env change, or merge was executed. |
| 11 | Runtime and migration role separation established | **BLOCKED (design only)** | Live roles exist: `rhema_app` has no DDL, `rhema_backup` is SELECT-only, `rhema_migrator` owns tables and has schema CREATE; `rhema_prod` is over-privileged and is a member of all three. Vercel runtime identity is not observed and `MIGRATION_DATABASE_URL` is absent. Disposable drill validated the migration command; see `MIGRATION_CREDENTIAL_SEPARATION.md`. |

## 2. Overall decision

**BLOCKED ON RESTORE VERIFICATION AND ROLE SEPARATION.**

The live Neon identity, branch, database, migration ledger, table count, and migration-role
membership are now independently verified. The migration procedure also succeeds on a
representative disposable baseline. Two release blockers remain:

1. Recovery proof: the encrypted backup object is retrievable, but it has not been
   decrypted and restored because no age private identity is available.
2. Role separation: the required roles exist and the exact migration command works on a
   disposable database, but the Vercel runtime identity is unconfirmed and
   `MIGRATION_DATABASE_URL` is absent. See `MIGRATION_CREDENTIAL_SEPARATION.md`.

Do not treat the successful Vercel deployment as a successful production release. The
application code is ahead of the database by three migrations, and a failed migration must
have a tested restore path before production execution is authorized.

## 3. Outstanding risks

1. **Backup/recovery risk:** A fresh backup object was retrieved, but no age identity is
   configured, so it has not been decrypted or restored; no Neon restore point is verified.
2. **Migration-command risk:** `MIGRATION_DATABASE_URL` is not configured for the existing
   `db:deploy` script. The production URL role `rhema_prod` is a member of
   `rhema_migrator` and can assume ownership, but the deploy command must be corrected or
   the secret added before execution.
3. **Residual backup-target risk:** Backup and production credentials resolve to the same
   database/role, but no independent Neon PITR/branch restore point has been verified.
4. **Lock/index risk:** Non-concurrent index creation on `AquacultureIncident` and
   `MortalityRecord`, plus FK validation, may briefly lock or scan populated tables.
   Production row counts are unknown.
5. **Runtime-role risk:** The observed role `rhema_prod` has `CREATEDB`, `CREATEROLE`, and
   membership in `rhema_migrator`. Confirm that the runtime does not use this privileged
   role, and keep migration credentials separate from the application runtime.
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

Complete the remaining recovery evidence before authorizing production migration:

1. Supply the protected age identity as `BACKUP_AGE_IDENTITY` (or run the restore drill
   locally with `AGE_IDENTITY_FILE`) and complete decryption plus restore into a disposable
   PostgreSQL 16 database.
2. Verify the restored database has 45 public tables, both migration rows, and usable
   representative tables.
3. Provide `MIGRATION_DATABASE_URL` for `npm run db:deploy`, or use
   `PRODUCTION_DATABASE_URL` with a reviewed command that assumes the migration role.
4. Verify a Neon restore point/branch in addition to the logical backup.
5. Only then authorize migrations 3–5; keep the historical import as a separate approval.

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
| Read-only production preflight (`production-preflight-readonly`, run `51675803823`) | exit 0; live identity, ledger, schema, and privileges verified |
| Fresh encrypted production backup (`encrypted-dropbox-backup`, run `51675155351`) | success; object `rhema-farm-os-postgres-20261224T220523Z.tar.gz.age` |
| Backup retrieval/restore drill (`backup-restore-drill`, run `51676100696`) | object downloaded, 25,003 bytes; decryption/restore blocked on missing age identity |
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
