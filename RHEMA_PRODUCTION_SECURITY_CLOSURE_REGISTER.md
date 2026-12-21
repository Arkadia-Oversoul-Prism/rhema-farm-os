# Rhema Production Security Closure Register

Checkpoint: 2026-12-21T12:56Z  
Repository: `Arkadia-Oversoul-Prism/rhema-farm-os`

## Status summary

| Status | Count |
|---|---:|
| VERIFIED COMPLETE | 2 |
| IMPLEMENTED, NOT VERIFIED | 0 |
| OPEN | 7 |
| BLOCKED BY ACCESS | 2 |
| REQUIRES HUMAN DECISION | 1 |

No P0 finding is recorded. Production activation remains blocked by P1 findings.

## Register

### SEC-01 — CR05–CR08 reviewed implementation

| Field | Value |
|---|---|
| Severity | P1 |
| Status | **VERIFIED COMPLETE** — reviewed branch only |
| Evidence | `30eecfd`, `6fdbe95`, `7629a44`, `a120937`, `8b6ec81`, `cd29ff3`, `f368e0b`, `1d3e750`, `c27ddb6` are ancestors of `c27ddb6`. Current full suite: 121/121 pass. AI governance suite: 24/24 pass. |
| Remaining action | None on the reviewed branch. Production deployment is tracked separately in SEC-07. |
| Required authorization | None for branch verification. |
| Verification criteria | Ancestry and tests remain green at the reviewed commit. |

### SEC-02 — Production runtime database identity

| Field | Value |
|---|---|
| Severity | P1 |
| Status | **BLOCKED BY ACCESS** |
| Evidence | The user reports a previous production observation of `rhema_prod`; this was not independently re-verified in the current environment. Required identity is `rhema_app`. Current production `GET /api/admin/database-role` returns 404 at `2026-12-21T12:56:36Z`; no diagnostic deployment or authenticated identity response is present. |
| Remaining action | Deploy the isolated diagnostic commit `1b95402` to production, authenticate as ADMIN, call `GET /api/admin/database-role`, and record `current_user`; or run the equivalent read-only Neon `pg_stat_activity` observation while exercising `/api/health`. |
| Required authorization | Vercel production deployment access and an authenticated ADMIN session with `user:manage`. |
| Verification criteria | An observed production application connection explicitly reports `rhema_app`; a `rhema_prod` or other privileged result is UNSAFE. |

### SEC-03 — AuditEvent mutation grants

| Field | Value |
|---|---|
| Severity | P1 |
| Status | **OPEN** |
| Evidence | Previous operator evidence reports `rhema_app` held SELECT, INSERT, UPDATE and DELETE on `AuditEvent`. No current production grant inspection was available. The local correction test removed UPDATE and DELETE and retained SELECT/INSERT, but no production correction is evidenced. Column-level and inherited privileges remain unverified. |
| Remaining action | Inspect direct, column-level, inherited and ownership privileges for the actual runtime role; then apply the separately approved `REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER` correction only if the runtime is confirmed as `rhema_app`. |
| Required authorization | Separate production database grant approval after SEC-02 is resolved. |
| Verification criteria | Runtime role has SELECT and INSERT on `AuditEvent`; UPDATE and DELETE are denied; column-level and inherited paths do not restore mutation; operator role can still perform approved maintenance. |

### SEC-04 — Migration credential identity

| Field | Value |
|---|---|
| Severity | P1 |
| Status | **BLOCKED BY ACCESS** |
| Evidence | GitHub workflow `migrate-staging-to-production.yml` references `PRODUCTION_DATABASE_URL`; the secret value was not displayed. No `SELECT current_user` evidence establishes that it authenticates as `rhema_prod`. |
| Remaining action | Run a read-only identity check using the migration credential and record the role. |
| Required authorization | Authorized production database operator access; no secret display. |
| Verification criteria | Migration credential authenticates as `rhema_prod`; it is not the application runtime credential. |

### SEC-05 — Backup and restore credentials and execution

| Field | Value |
|---|---|
| Severity | P1 |
| Status | **OPEN** |
| Evidence | `scripts/backup.sh` and `scripts/restore.sh` require `DATABASE_URL`. `.github/workflows` contains only `initialize-staging.yml`, `migrate-staging-to-production.yml` and `validate.yml`; no backup or restore workflow exists. No dedicated backup/restore credential or execution environment is evidenced. |
| Remaining action | Establish dedicated backup and restore identities and execution environments; add tested recovery workflows. Do not use the runtime credential. |
| Required authorization | Human decision and production infrastructure approval. |
| Verification criteria | Backup and restore run under a non-runtime identity; restore is tested against an isolated database; recovery evidence exists. |

### SEC-06 — Pending production migrations

| Field | Value |
|---|---|
| Severity | P1 |
| Status | **OPEN** |
| Evidence | Production `main` has two migrations: `20261212000000_init` and `20261212010000_stock_movement_division`. Reviewed `c27ddb6` has four, adding `20261217014018_ai_governance` and `20261217050000_ai_governance_security`. Previous production inspection reported 45 public tables versus 54 on the reviewed branch. No migration was applied in this checkpoint. |
| Remaining action | Take a verified backup, review the two migrations, apply them under the approved migration identity, and verify schema and application behavior. |
| Required authorization | Separate production migration approval after backup and credential separation. |
| Verification criteria | `prisma migrate status` is clean; 54 tables and expected constraints/indexes exist; application health and security tests pass. |

### SEC-07 — Production deployment drift

| Field | Value |
|---|---|
| Severity | P1 |
| Status | **OPEN** |
| Evidence | Production is `50b2ba8`, deployment `Ba7896o4zmGWhxpV29v9sFdcPim1`, Vercel status success. CR05–CR08 are not ancestors of `main`. Current `/api/health` returns 200; `/api/admin/database-role` returns 404. |
| Remaining action | Deploy the reviewed commit only after SEC-02, SEC-03, SEC-04, SEC-05 and SEC-06 are resolved and approved. |
| Required authorization | Separate production deployment approval. |
| Verification criteria | Vercel production serves the reviewed commit; health remains 200; security tests and authenticated acceptance checks pass. |

### SEC-08 — Durable storage and AI/import environment

| Field | Value |
|---|---|
| Severity | P2 |
| Status | **OPEN** |
| Evidence | `src/lib/storage.ts` defaults to `process.cwd()/storage/media`; `src/lib/ai/import-storage.ts` defaults to `process.cwd()/storage/imports`. Vercel’s filesystem is ephemeral and not shared across function instances. `.env.example` requires `MEDIA_ROOT`, `IMPORT_ROOT`, `AI_TOKEN_SECRET`, `AI_PUBLIC_BASE_URL` and related limits. Current production values were not available for verification. |
| Remaining action | Configure durable storage and all required AI/import environment variables; verify workbook and media persistence across function instances. |
| Required authorization | Production configuration approval. |
| Verification criteria | An uploaded workbook and media file remain retrievable after a new function instance; required variables are present without exposure. |

### SEC-09 — Neon network and privilege posture

| Field | Value |
|---|---|
| Severity | P2 |
| Status | **OPEN** |
| Evidence | Previous operator evidence reports public connections enabled and an empty IP allowlist. Current Neon console/API access was unavailable in this environment. The runtime role inventory and effective privileges were not re-verified. |
| Remaining action | Decide whether to enable a Neon IP allowlist or formally accept the network exposure; re-inspect role attributes and memberships. |
| Required authorization | Human decision and Neon network/role approval. |
| Verification criteria | Network policy is explicit and documented; role attributes and memberships are recorded; no unintended superuser or owner path exists. |

### SEC-10 — Runtime identity diagnostic handoff

| Field | Value |
|---|---|
| Severity | P2 |
| Status | **OPEN** |
| Evidence | Diagnostic branch `security/production-runtime-identity-diagnostic-baseline` is pushed at `1b95402`; cleanup branch is pushed at `95a84dd`. Diagnostic route is absent from current production (`404`). No Vercel deployment of the diagnostic or authenticated role response exists. |
| Remaining action | Deploy `1b95402`, capture the authenticated `current_user`, then deploy cleanup `95a84dd` and verify 404 and health 200. |
| Required authorization | Vercel deployment access and ADMIN session; both are outside this checkpoint. |
| Verification criteria | Diagnostic deployment READY; authenticated response records role and `checkedAt`; cleanup deployment READY; diagnostic 404; health 200. |

### SEC-11 — Work preservation and remote reachability

| Field | Value |
|---|---|
| Severity | P2 |
| Status | **VERIFIED COMPLETE** |
| Evidence | All completed local branches were pushed without force and verified against `git ls-remote`; preservation branch contains the untracked runtime-identity report and this register. |
| Remaining action | None. |
| Required authorization | None. |
| Verification criteria | Remote branch SHAs equal local SHAs; reports are reachable on GitHub. |

### SEC-12 — Backup/restore and production changes not executed

| Field | Value |
|---|---|
| Severity | P1 |
| Status | **REQUIRES HUMAN DECISION** |
| Evidence | This checkpoint did not run migrations, grants, credential changes, network changes, deployments, imports, backups or restores. Production remains at `50b2ba8`. |
| Remaining action | Approve a sequenced remediation plan: identity verification, audit grants, backup/recovery, migration credential confirmation, migrations, deployment. |
| Required authorization | Explicit human approval for each production-changing step. |
| Verification criteria | Each step has a separate approval record and post-change evidence. |

## Evidence boundaries

- The previous observation that production used `rhema_prod` is treated as a user/operator report, not as independently verified current evidence.
- No claim is made that runtime credential separation is corrected.
- No claim is made that AuditEvent grants are corrected in production.
- No production database, Vercel deployment, migration, grant, credential or network change was made during this checkpoint.

## Recommended sequence

1. Resolve SEC-02 with a live identity observation.
2. If the runtime is `rhema_app`, resolve SEC-03; otherwise remediate runtime credential separation first.
3. Confirm SEC-04 and establish SEC-05.
4. Take and verify a backup.
5. Apply SEC-06 migrations.
6. Deploy SEC-07 only after the preceding controls are verified.
7. Resolve SEC-08 and SEC-09 before declaring production closure.
