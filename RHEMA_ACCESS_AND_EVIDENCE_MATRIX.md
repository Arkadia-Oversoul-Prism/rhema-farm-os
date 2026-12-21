# Rhema Farm OS — Access and Evidence Matrix

Read-only checkpoint: `2026-12-21T13:07Z`  
Preservation baseline: `security/rhema-preservation-checkpoint` at `7bfa008f625579bd862f78e2954920b35d5e55d9`

## 1. Executive status

# NO-GO

Production activation remains blocked.

- Gate 0 is **PARTIAL / BLOCKED**: OpenHands has repository and public-endpoint evidence, but no authenticated Vercel, Neon or production ADMIN access.
- Gate 1 is **BLOCKED**: the actual production PostgreSQL role is not established.
- The previous `rhema_prod` observation is **operator-reported**, not independently verified in this mission.
- The current diagnostic endpoint returns 404; health returns 200.
- No production deployment, database write, migration, grant, credential, workflow or network change was made.

## 2. Evidence classification legend

| Code | Meaning |
|---|---|
| **IV** | Independently verified in this mission from repository or public/GitHub metadata |
| **HIST** | Historical test evidence from the preservation checkpoint; not rerun here |
| **OR** | Operator/user-reported; not independently re-verified |
| **IN** | Inferred from repository code or configuration |
| **UA** | Unavailable because required authenticated access is absent |

## 3. Verified baseline

| Item | Evidence | Class |
|---|---|---|
| Preservation branch | `security/rhema-preservation-checkpoint` | IV |
| Preservation HEAD | `7bfa008f625579bd862f78e2954920b35d5e55d9` | IV |
| Working tree | Clean; no staged, unstaged or untracked files | IV |
| Preservation reports | All three reports present on the checkpoint | IV |
| CR05–CR08 chain | `30eecfd`, `6fdbe95`, `7629a44`, `a120937`, `8b6ec81`, `cd29ff3`, `f368e0b`, `1d3e750`, `c27ddb6` are ancestors of `c27ddb6` | IV |
| CR08 reviewed commit | `c27ddb6d9e7802810e6cb6d9c4859bf71f41fa91` | IV |
| Production baseline | `50b2ba8ceb31b1bc889096dcd72eeaa0aedfeead` | IV |
| CR08 in production main | **No**; `git merge-base --is-ancestor c27ddb6 main` exits 1 | IV |
| Full suite | 121/121 pass at CR08 | HIST |
| AI governance suite | 24/24 pass at CR08 | HIST |
| Production deployment | `Ba7896o4zmGWhxpV29v9sFdcPim1`; Vercel status success; completed `2026-12-14T05:49:34Z` | IV |
| Open PRs | None | IV |
| Current production health | HTTP 200 at `2026-12-21T13:07:43Z` | IV |
| Current diagnostic endpoint | HTTP 404 at `2026-12-21T13:07:43Z` | IV |
| Production migrations | Two migrations on `main` | IV |
| Reviewed migrations | Four migrations on `c27ddb6`; two additional | IV |
| Backup workflows | None; only initialize, migrate and validate workflows | IV |
| Backup/restore scripts | Both require `DATABASE_URL`; no dedicated credential | IV |
| Media/import storage defaults | Local filesystem paths | IN |
| OpenHands Vercel API | HTTP 403, missing authentication token, `2026-12-21T13:07:50Z` | IV |
| OpenHands Neon API | HTTP 401, supplied credentials fail authentication, `2026-12-21T13:07:50Z` | IV |

## 4. Full access and evidence matrix

| # | Evidence area | Must establish | Current evidence | Class | Missing access | Can OpenHands obtain without human access? | Exact human action required | Expected sanitized evidence | Gate | Blocks activation? |
|---:|---|---|---|---|---|---|---|---|---|---|
| 1 | Vercel deployment and environment metadata | Exact project, production deployment, commit, environment-variable presence | Project `rhema-farm-os` (`prj_JMMNhZXFi1YIkVLm5x5UiJXAWUZb`), team `arkadia-prism`, deployment `Ba7896o4zmGWhxpV29v9sFdcPim1`, commit `50b2ba8`, status success | IV for deployment; UA for environment | `VERCEL_TOKEN` or authenticated CLI/project link; dashboard login | **No** | Authenticated Vercel operator reads deployment and environment metadata; do not expose values | Deployment ID, commit, READY state, variable names and presence only | 0, 5 | Yes |
| 2 | Production runtime PostgreSQL identity | Actual role used by Vercel Prisma connections | Previous `rhema_prod` report; current diagnostic 404; health 200; no live role | OR for prior role; UA current | Neon SQL/API or ADMIN session to diagnostic | **No** | Deploy `1b95402`, authenticate ADMIN, call `GET /api/admin/database-role`, capture role/checkedAt; then deploy cleanup `95a84dd` | HTTP status, deployment ID, commit, role, checkedAt | 1 | Yes |
| 3 | Neon production database access | Read-only access to project, branch and database | Project `round-mud-13038938`, branch `br-hidden-pine-amipdgav`, database `rhema_farm_os` known from operator context; no session | OR / UA | Neon API key or console session | **No** | Authorized operator runs read-only SQL or grants read-only access; no credentials in chat | Timestamped query output, database/branch identifiers, no connection strings | 0–2 | Yes |
| 4 | Migration credential identity | Role authenticated by GitHub `PRODUCTION_DATABASE_URL` | Workflow references the secret; value not readable; no `current_user` evidence | UA | Authorized execution with the migration credential | **No** | Authorized operator runs `SELECT current_user` with the migration secret and records role only | Role name, timestamp, query name | 4 | Yes |
| 5 | AuditEvent table privileges | Direct table privileges for actual runtime role | Previous operator report: SELECT, INSERT, UPDATE, DELETE; no current live evidence; local correction test only | OR / UA | Production SQL read access | **No** | Run `has_table_privilege` and `information_schema.role_table_grants` for the actual role | Boolean privilege matrix | 2 | Yes |
| 6 | AuditEvent column and inherited privileges | Column grants, role memberships, ownership and grant paths | No current production evidence; previous report did not fully resolve column/inherited paths | UA | Production SQL read access | **No** | Query column privileges, `pg_auth_members`, ownership and inheritance | Column/role/ownership matrix | 2 | Yes |
| 7 | Broader database privileges and role memberships | SUPERUSER, CREATEDB, CREATEROLE, BYPASSRLS, memberships, public schema and table grants | Candidate role attributes previously reported; actual runtime unknown | OR / UA | Production SQL read access | **No** | Read-only role and privilege inventory | Sanitized role attribute table | 2 | Yes |
| 8 | Backup identity and execution environment | Dedicated non-runtime backup identity and execution host | No backup workflow; `scripts/backup.sh` requires `DATABASE_URL` | IV / IN | Backup credential and environment | **No** | Human designates backup identity and execution environment; test without production write | Identity, environment, script version, no secret | 3 | Yes |
| 9 | Backup and restore proof | Verified backup, checksums and isolated restore | No current backup set or restore evidence | UA | Backup/restore execution access | **No** | Run backup and restore against a disposable database or approved isolated target | Backup ID, checksums, restore result, RPO/RTO | 3 | Yes |
| 10 | Migration status and pending migrations | Applied migration state and schema parity | Production has 2 migrations; reviewed has 4; prior operator reported 45 vs 54 tables; no live status | IV for file diff; OR for table count; UA live | Production migration status access | **No** | Authorized operator runs `prisma migrate status` and read-only schema inspection | Migration list, table count, constraint/index summary | 4 | Yes |
| 11 | Production deployment readiness | Whether reviewed commit can be deployed safely | Production `50b2ba8`; CR05–CR08 absent; Vercel READY; no migrations applied | IV | Deployment and migration approvals | **No** | Human approval only after Gates 1–4 | Deployment ID, commit, READY, smoke-test results | 5 | Yes |
| 12 | AI/import environment and durable storage | Required variables and persistence across Vercel instances | `.env.example` requires `AI_TOKEN_SECRET`, `AI_PUBLIC_BASE_URL`, `IMPORT_ROOT`, `MEDIA_ROOT`; code defaults to local paths | IN / UA production values | Vercel environment and storage inspection | **No** | Inspect variable presence and storage durability without exposing values | Variable presence booleans; persistence test result | 0, 5 | Yes |
| 13 | Neon network posture | Public connectivity and allowlist policy | Previous operator report: public connections enabled, empty allowlist; no current console access | OR / UA | Neon console/API read access | **No** | Authorized operator records policy or approves risk acceptance | Policy state, timestamp, decision | 0, 2 | Yes |

## 5. Gate sequence

### Gate 0 — Access attestation

| Field | Requirement |
|---|---|
| Entry condition | Preservation checkpoint is clean and reports are present. |
| Required evidence | Named owner and access path for Vercel, Neon, ADMIN session, migration credential, backup environment and network console. |
| Exit criteria | Every evidence area has an owner and a read-only access method; no secret is exposed. |
| Stop conditions | Missing owner; request to paste secrets; any proposed production write. |
| Current status | **PARTIAL / BLOCKED**. GitHub and public evidence are available; Vercel, Neon, ADMIN and migration access are not. |

### Gate 1 — Production runtime identity

| Field | Requirement |
|---|---|
| Entry condition | Gate 0 complete; diagnostic `1b95402` and cleanup `95a84dd` available. |
| Required evidence | Authenticated `GET /api/admin/database-role` response, or equivalent `pg_stat_activity` observation, tied to the production deployment. |
| Exit criteria | Role is exactly `rhema_app`; evidence includes deployment ID, commit, timestamp and `checkedAt`. |
| Stop conditions | Role is `rhema_prod` or another privileged/unexpected role; authentication fails; diagnostic cannot be deployed; endpoint is not cleaned up. |
| Current status | **BLOCKED**. Current endpoint is 404; prior `rhema_prod` is operator-reported only. |

### Gate 2 — Database privilege audit

| Field | Requirement |
|---|---|
| Entry condition | Gate 1 passes with `rhema_app`. |
| Required evidence | Direct, column, inherited and ownership privileges; role attributes; broader schema grants. |
| Exit criteria | Runtime can SELECT/INSERT audit records but cannot UPDATE, DELETE, TRUNCATE, alter ownership or inherit elevated access. |
| Stop conditions | Any elevated path; runtime not `rhema_app`; missing column/inherited evidence. |
| Current status | **BLOCKED** by production SQL access. |

### Gate 3 — Backup and restore proof

| Field | Requirement |
|---|---|
| Entry condition | Gate 2 passes; backup identity and execution environment designated. |
| Required evidence | Backup checksums, metadata, isolated restore result, recovery timing. |
| Exit criteria | Restore is proven on a disposable database; production is not used for the test. |
| Stop conditions | Runtime credential used for backup; no isolated restore; unverified checksums. |
| Current status | **OPEN / BLOCKED**; no backup workflow or dedicated identity exists. |

### Gate 4 — Migration credential and migration review

| Field | Requirement |
|---|---|
| Entry condition | Gate 3 passes; verified backup exists. |
| Required evidence | Migration credential role, `prisma migrate status`, migration diff review and rollback plan. |
| Exit criteria | Migration credential is `rhema_prod`; two pending migrations are reviewed; backup is verified. |
| Stop conditions | Credential role mismatch; no backup; migration requires unreviewed schema changes. |
| Current status | **BLOCKED** by migration credential and live status access. |

### Gate 5 — Reviewed deployment

| Field | Requirement |
|---|---|
| Entry condition | Gates 1–4 pass; explicit deployment approval. |
| Required evidence | Vercel deployment of reviewed commit, READY status, health response, migration state. |
| Exit criteria | Production serves CR05–CR08; health and smoke tests pass. |
| Stop conditions | Any prior gate fails; deployment includes unrelated changes; migrations not applied. |
| Current status | **NOT STARTED**. Production remains `50b2ba8`. |

### Gate 6 — Live verification and register closure

| Field | Requirement |
|---|---|
| Entry condition | Gate 5 passes; production verification access available. |
| Required evidence | Live authenticated acceptance tests, audit evidence, permission-boundary tests and final register updates. |
| Exit criteria | All P1 findings are verified complete or explicitly accepted; no open P1 remains. |
| Stop conditions | Any P1 remains open; evidence is operator-reported only; regression appears. |
| Current status | **NOT STARTED**. |

## 6. Exact human actions required next

1. **Vercel**: an authenticated operator confirms project `prj_JMMNhZXFi1YIkVLm5x5UiJXAWUZb`, deploys diagnostic `1b95402` to production, and later cleanup `95a84dd`; or provides OpenHands a securely injected deployment credential. Do not paste tokens.
2. **ADMIN session**: an ADMIN with `user:manage` calls `GET /api/admin/database-role` and records only status, role and `checkedAt`. Do not paste session cookies.
3. **Neon**: an authorized operator runs the read-only `pg_stat_activity`, privilege and role-membership queries. No connection strings in chat.
4. **Migration credential**: an authorized operator runs `SELECT current_user` using `PRODUCTION_DATABASE_URL` and reports only the role.
5. **Backup/restore**: a human designates a non-runtime backup identity and an isolated restore target, then provides proof.
6. **Migrations**: after backup proof, an authorized operator reports `prisma migrate status` and reviews the two pending migrations.
7. **Network/storage**: an authorized operator records Neon network policy and Vercel variable presence without exposing values.

## 7. Sanitized evidence templates

### Runtime identity

```json
{
  "capturedAt": "ISO-8601",
  "deploymentId": "Vercel deployment ID",
  "commit": "40-character SHA",
  "httpStatus": 200,
  "authenticated": true,
  "role": "rhema_app | rhema_prod | other",
  "checkedAt": "ISO-8601"
}
```

### Migration credential

```json
{
  "capturedAt": "ISO-8601",
  "source": "PRODUCTION_DATABASE_URL",
  "query": "SELECT current_user",
  "role": "role-name-only"
}
```

### Privilege audit

```text
role | table | privilege | grantable | grant_path | inherited_from
-----|-------|-----------|-----------|------------|---------------
```

### Backup proof

```json
{
  "backupId": "identifier",
  "createdAt": "ISO-8601",
  "checksumVerified": true,
  "restoreTarget": "isolated-database-name",
  "restoreResult": "pass | fail",
  "runtimeCredentialUsed": false
}
```

## 8. Explicit unresolved questions

1. Is the live production runtime role still `rhema_prod`, or has it been changed to `rhema_app`?
2. Does the migration credential authenticate as `rhema_prod`?
3. Are AuditEvent UPDATE and DELETE still granted, directly or through inheritance?
4. Are there column-level or ownership paths that restore audit mutation?
5. Have the two reviewed migrations been applied to production?
6. Is a production backup restorable in an isolated environment?
7. Are durable media and import storage configured for Vercel?
8. Are all required AI/import environment variables present?
9. Is the Neon public-connection/allowlist posture accepted or unresolved?
10. Has any diagnostic deployment occurred since the last 404 observation?

## 9. Production activation blockers

| Blocker | Status |
|---|---|
| Gate 0 access attestation | **BLOCKED** |
| Gate 1 runtime identity | **BLOCKED** |
| Gate 2 privilege audit | **BLOCKED** |
| Gate 3 backup/restore proof | **OPEN / BLOCKED** |
| Gate 4 migration credential and review | **BLOCKED** |
| Gate 5 reviewed deployment | **NOT STARTED** |
| Gate 6 live verification | **NOT STARTED** |

## 10. Final go/no-go

# NO-GO

Production activation is not authorized.

If production runtime identity is `rhema_prod`, Gate 1 remains **BLOCKED** and no production activation may proceed. No runtime credential separation or AuditEvent grant correction is claimed as verified.

## 11. Execution-boundary confirmation

| Item | Status |
|---|---|
| Production deployment | **No** |
| Production database write or DDL | **No** |
| Grant, revoke, role or credential change | **No** |
| Migration execution | **No** |
| Workflow dispatch | **No** |
| Secret or environment-variable change | **No** |
| Network policy change | **No** |
| Production backup or restore | **No** |
| Production import or data change | **No** |
| Branch merge or pull request | **No** |
| Secret value displayed, copied or committed | **No** |

This mission added only the documentation file `RHEMA_ACCESS_AND_EVIDENCE_MATRIX.md` on a documentation-only branch. The preservation checkpoint and its reports were not modified.
