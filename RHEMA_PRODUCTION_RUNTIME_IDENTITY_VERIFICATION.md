# Rhema Production Runtime Identity Verification

## A. Executive result

# UNRESOLVED

The live Vercel production application was exercised and returned successful database-backed health responses, but the authenticated PostgreSQL role used by its Prisma connection could not be observed.

No production connection-activity query was available because this environment has no authenticated Neon SQL/API access. The production `DATABASE_URL` value could not be decrypted. The temporary diagnostic remains undeployed as required.

The candidate role `rhema_app` is not confirmed. The candidate role `rhema_prod` is not confirmed. The actual runtime role is unknown.

## B. Production deployment identity

| Item | Evidence |
|---|---|
| Production URL | `https://rhema-farm-os.vercel.app` |
| Deployment ID | `Ba7896o4zmGWhxpV29v9sFdcPim1` — present in the Vercel target URL returned by GitHub commit status |
| Production commit | `50b2ba8ceb31b1bc889096dcd72eeaa0aedfeead` |
| Commit timestamp | `2026-12-14T06:36:43+01:00` |
| Vercel status | `success`, “Deployment has completed” |
| Vercel status timestamp | `2026-12-14T05:49:34Z` |
| Production branch | `main` |
| Deployment target | production, per Vercel status metadata and repository homepage |

The reviewed commit `c27ddb6d9e7802810e6cb6d9c4859bf71f41fa91` is not an ancestor of production `main`.

## C. Database observation evidence

### Target

| Item | Value |
|---|---|
| Neon project | `rhema-farm-os-production` |
| Neon project ID | `round-mud-13038938` |
| Production branch | `br-hidden-pine-amipdgav` |
| Database | `rhema_farm_os` |
| Candidate runtime role | `rhema_app` |
| Privileged operator role | `rhema_prod` |

### Observation access

No authenticated Neon observation path was available.

| Probe | Result |
|---|---|
| Neon API without credentials | HTTP 401 — “supplied credentials do not pass authentication” |
| Vercel API without credentials | HTTP 403 — “request is missing an authentication token” |
| Neon console browser session | Login page; no authenticated session |
| Production `DATABASE_URL` decryption | Not available |
| `pg_stat_activity` query | Not executed |

The exact required query could not be run:

```sql
SELECT
    usename,
    application_name,
    client_addr,
    state,
    count(*) AS connection_count
FROM pg_stat_activity
WHERE datname = 'rhema_farm_os'
GROUP BY
    usename,
    application_name,
    client_addr,
    state
ORDER BY
    usename,
    application_name,
    client_addr,
    state;
```

No sanitized `pg_stat_activity` rows are reported because no rows were observed. No Neon connection logs or query-history records were available.

### Application read exercised

The selected executable operation was the existing health endpoint:

```text
GET https://rhema-farm-os.vercel.app/api/health
```

Repository evidence:

```ts
// src/app/api/health/route.ts
await prisma.$queryRaw`SELECT 1`;
```

This is a genuine PostgreSQL read through the application's normal Prisma client. It does not mutate data.

Three observation cycles were performed:

| Cycle | Observation start (UTC) | HTTP | Response time |
|---:|---|---:|---|
| 1 | `2026-12-20T22:42:25Z` | 200 | `2026-12-20T22:42:27.782Z` |
| 2 | `2026-12-20T22:42:28Z` | 200 | `2026-12-20T22:42:28.965Z` |
| 3 | `2026-12-20T22:42:29Z` | 200 | `2026-12-20T22:42:30.131Z` |

The 200 responses prove that the live application reached a working database connection. They do not reveal the PostgreSQL role.

### Authenticated read attempt

The intended authenticated read was:

```text
GET /api/audit?limit=1
```

Repository evidence:

```ts
const actor = await requireActor();
if (!hasCapability(actor, "audit:read")) throw new ApiError(403, ...);
await prisma.auditEvent.findMany({ ... });
```

This operation uses the normal Prisma client and performs a genuine `AuditEvent` read.

A production credential login attempt using the available seed credential did not establish a session:

| Step | HTTP result |
|---|---:|
| `GET /api/auth/csrf` | 200 |
| `POST /api/auth/callback/credentials` | 302 |
| `GET /api/audit?limit=1` | 401 |
| `GET /api/auth/session` | 200, but no authenticated audit access |

The authenticated read was therefore not established. No production password or session token is included in this report.

### Operator-session distinction

No operator `pg_stat_activity` session was used. There is no observed application row to compare against an operator row. The evidence cannot distinguish an application connection from an inspection connection because no inspection connection was available.

## D. Actual runtime identity

| Item | Result |
|---|---|
| Exact PostgreSQL role | **Not established** |
| Candidate | `rhema_app` |
| Evidence of binding | None |
| Confidence | **None for the binding** |
| Limitations | Vercel secret value not decryptable; Neon API/SQL not accessible; diagnostic undeployed |

The only direct runtime evidence is that Vercel production successfully executes `SELECT 1` through `src/lib/db.ts`. The Prisma client reads `DATABASE_URL`, but the value and its PostgreSQL identity are not visible.

The operator’s prior Neon inspection establishes that `rhema_app` and `rhema_prod` exist and have different privilege postures. It does not establish which one Vercel uses.

## E. Privilege assessment

Because the actual runtime role is unknown, no effective privilege is attributed to the production application.

### Candidate `rhema_app` — operator-reported, not binding-verified

| Property | Reported result |
|---|---|
| LOGIN | Yes |
| SUPERUSER | No |
| CREATEDB | No |
| CREATEROLE | No |
| BYPASSRLS | No |
| Public schema CREATE | No |
| Membership in database owner | No |
| Membership in `neon_superuser` | No |
| Ownership of public tables | None; all 45 owned by `rhema_prod` |
| `AuditEvent` table privileges | SELECT, INSERT, UPDATE, DELETE |

### Candidate `rhema_prod` — operator-reported, not binding-verified

`rhema_prod` is the database owner and has privileged operator membership. If the runtime uses this role, the runtime is **UNSAFE** and the `rhema_app` grant correction is not a solution.

### AuditEvent mutation

| Scenario | Can update/delete audit rows? |
|---|---|
| Runtime is `rhema_app` | Yes, per operator-reported grants |
| Runtime is `rhema_prod` | Yes, through ownership/privileged access |
| Runtime is another role | Unknown; must be inspected |

Column-level privileges and inherited privileges were not independently inspected on production. No production grants were changed.

## F. Security decision

It is **not safe to request approval for the AuditEvent correction as a production solution yet**.

The correction is appropriate only if the actual runtime role is `rhema_app`. If the runtime role is `rhema_prod` or another privileged role, credential separation must be corrected first.

The correction has been tested successfully on a disposable environment and remains a valid candidate remediation. It has not been applied to production.

## G. Remaining blockers

1. Production runtime role is unresolved.
2. No authenticated production read session was established.
3. Production `pg_stat_activity`, connection logs and query history were unavailable.
4. Production `AuditEvent` grants, column privileges and inherited privileges were not independently inspected.
5. Migration workflow identity is unverified.
6. Backup and restore workflows do not exist; their scripts use `DATABASE_URL`.
7. Production is serving pre-remediation `50b2ba8`; CR05–CR08 are not deployed.
8. Two migrations are pending; production has 45 tables versus 54 on the reviewed branch.
9. Production storage and AI/import environment configuration remain unverified.
10. Neon public connectivity and empty allowlist remain an open P2 risk.

## H. Next action

Run the exact read-only `pg_stat_activity` query as `rhema_prod` while triggering:

```text
GET https://rhema-farm-os.vercel.app/api/health
```

This is the single next action. It requires no deployment and no production mutation.

- If the observed application row is `rhema_app`, the runtime identity is CONFIRMED and the AuditEvent correction can be requested for separate approval.
- If it is `rhema_prod` or another privileged role, stop and classify the result UNSAFE.
- If the connection is too transient, use Neon connection logs or query history for the same window; do not deploy the diagnostic without separate approval.

## I. Production-untouched confirmation

| Item | Status |
|---|---|
| Production code changed | **No** |
| Deployment or promotion | **No** |
| Production data changed | **No** |
| Grants or roles changed | **No** |
| Migrations or DDL | **No** |
| Secrets or environment variables changed | **No** |
| GitHub workflows dispatched | **No** |
| Network policies changed | **No** |
| Diagnostic endpoint deployed | **No** |
| CR08 commit changed | **No** |
| Production commit changed | **No** |
| Diagnostic commit changed | **No** |

The production health endpoint was read three times. A production credential login attempt was made but did not establish an authenticated session. No production write occurred.

Local testing used disposable local PostgreSQL resources only. No production records were used.
