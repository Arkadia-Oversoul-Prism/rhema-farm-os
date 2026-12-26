# Production state

Audit timestamp: 2026-12-24T21:44:01Z
Audit branch: `docs/production-recovery-audit`
Audit base: `origin/main` at `d712da0983fbcf88e57458b9152c377129ddd235`

## 1. Repository and release state

| Item | Evidence |
|---|---|
| Current `origin/main` | `d712da0983fbcf88e57458b9152c377129ddd235` |
| Merge commit subject | `Merge pull request #6 from Arkadia-Oversoul-Prism/feat/rhema-governed-historical-import` |
| Merge parents | `2b59cd69453e193ca283f240ca5e7793fc3e01a2` and `5f8d790b50ecf3fe3e7c31cb1837c5caca12340e` |
| PR #6 state | `MERGED` at 2026-12-24T21:29:33Z |
| PR #6 head | `5f8d790b50ecf3fe3e7c31cb1837c5caca12340e` |
| PR #6 merge commit | `d712da0983fbcf88e57458b9152c377129ddd235` |
| Feature branch after merge | `docs/production-recovery-audit`, created from current `origin/main`; no production code changes in this audit |
| Main CI `validate` | `success` at 2026-12-24T21:31:46Z (run `51670274149`) |

The PR #6 head is an ancestor of the current merge commit:

```text
git merge-base --is-ancestor 5f8d790b50ecf3fe3e7c31cb1837c5caca12340e d712da0983fbcf88e57458b9152c377129ddd235
# exit 0
```

## 2. Vercel production deployment

The public production alias is `https://rhema-farm-os.vercel.app`.

### Deployment linked to current main

GitHub records a successful Vercel commit status on `d712da0`:

| Field | Value |
|---|---|
| Commit | `d712da0983fbcf88e57458b9152c377129ddd235` |
| Context | `Vercel` |
| State | `success` |
| Description | `Deployment has completed` |
| Created | 2026-12-24T21:30:27Z |
| Deployment dashboard target | `https://vercel.com/arkadia-prism/rhema-farm-os/4eBe8tGgVQDCwtfc8aDFp5H8tPo2` |

The PR #6 head also has a separate successful Vercel status for a preview deployment
(`CPgGNgvez2FagJdnGMnNRxg9iQYN`, preview URL
`rhema-farm-os-git-feat-rhema-governed-hist-b6c83e-arkadia-prism.vercel.app`).
The preview URL is protected by Vercel Authentication and returned `302` to
`vercel.com/sso-api` for every probed route.

### Public production responses

Observed at 2026-12-24T21:39Z to 21:42Z:

| Route | Status | Observation |
|---|---:|---|
| `GET /api/health` | `200` | `{"status":"ok","service":"rhema-farm-os","time":"..."}` |
| `GET /login` | `200` | Login page rendered; Auth.js CSRF and callback cookies set |
| `GET /api/auth/session` | `200` | `null` (no authenticated session) |
| `GET /api/auth/providers` | `200` | Credentials provider returned |
| `GET /api/auth/csrf` | `200` | CSRF token returned |
| `GET /api/archive/packages` | `401` | `{"error":"Sign in is required."}` |
| `GET /api/archive/records` | `401` | `{"error":"Sign in is required."}` |
| `GET /archive` | `307` | Redirect to `/login?callbackUrl=...` |

These responses prove that the production alias is running a codebase that contains the
PR #6 archive routes and a working Auth.js configuration. They do not prove the Neon
branch or the authenticated database behaviour.

### Build-asset corroboration

The production login page references
`/_next/static/css/c769321afa830db6.css`. A local `npm run build` at current main
`d712da0` produced the same CSS filename. Production chunk references
`1255-b84741b894bb9354.js`, `4bd1b696-f785427dddbba9fb.js`,
`polyfills-42372ed130431b0a.js`, and `webpack-c2f5a9bff0538040.js`; the local build
contains the same files. The `main-app-*.js` chunk hash differs
(production `3aa0f1e6…`, local `882204c8…`), which is not treated as a commit mismatch
because Next.js build IDs and build-host details can change that chunk.

### Deployment limitation

No Vercel API token or CLI session is available in this environment. The Vercel REST
API returns `403` with `missingToken: true`, and the Vercel deployment page redirects to
login. Therefore the alias-to-deployment binding could not be queried directly from
Vercel. The exact production commit is identified by the successful Vercel status on
`d712da0` plus the public alias behaviour and matching build assets; this is high-confidence
evidence, not a Vercel API record.

## 3. Neon production database

### Live read-only preflight — confirmed

A read-only GitHub Actions workflow (`production-preflight-readonly`, run
`51675803823`) connected with the existing `BACKUP_DATABASE_URL` and
`PRODUCTION_DATABASE_URL` secrets. It set `default_transaction_read_only = on`
for every session and observed `transaction_read_only = on` before and after
the queries.

| Item | Verified value |
|---|---|
| Database | `rhema_farm_os` |
| Role | `rhema_prod` |
| Neon project | `round-mud-13038938` |
| Neon branch | `br-hidden-pine-amipdgav` |
| Endpoint | `ep-sweet-cloud-amgue69a` |
| Server | PostgreSQL 16.16 |
| Migration ledger | exactly `20261212000000_init`, `20261212010000_stock_movement_division`; both finished, none rolled back |
| Public tables | 45 |
| Migration 3–5 objects | all eight probes null |
| `AquacultureIncident.cohortId` | absent |
| `MortalityRecord.inspectionId` | absent |
| Archive locator columns | absent |
| Existing counts | 2 units, 0 cycles, 0 cohorts, 0 incidents, 0 mortality records, 0 observations, 2 users |

Both backup and production credentials resolve to the same database, role,
project, branch, and endpoint. This confirms the task-provided identity and
rules out a runtime/database target mismatch.

### Privileges

`rhema_prod` is not superuser, but it has `CREATEDB` and `CREATEROLE`, `USAGE`
and `CREATE` on `public`, and is a member of `rhema_migrator`. The
`AquacultureIncident` and `MortalityRecord` tables are owned by
`rhema_migrator`; `rhema_prod` can assume that owner role. The `public` schema
is owned by `pg_database_owner`.

`MIGRATION_DATABASE_URL` is not configured in repository Actions secrets. The
existing `db:deploy` script requires it, so the production deploy command must
either receive that secret or explicitly use the production URL with the
reviewed migration role.

### Earlier API limitation

- `GET https://console.neon.tech/api/v2/projects/round-mud-13038938` returned `401`
  (“supplied credentials do not pass authentication”).
- `GET https://console.neon.tech/api/v2/projects/round-mud-13038938/branches/br-hidden-pine-amipdgav`
  returned `401`.
- No `NEON_API_KEY`, Neon CLI session, or Vercel token is present in this workspace.
- The Vercel project environment variables cannot be read without a Vercel token.

The Neon API limitation was bypassed only for read-only database queries by using the
existing GitHub Actions secrets; no Neon control-plane API was called successfully.

### Workspace database is not production

The workspace `DATABASE_URL` was inspected without printing its secret value:

| Setting | Value |
|---|---|
| Database | `personal_writer` |
| User | `personal_writer_app` |
| Neon project | `rapid-frog-85680350` |
| Neon branch | `br-purple-violet-bhefh1sv` |
| Endpoint | `ep-lucky-hat-bhx0y495` |

This is a different Neon project, branch, and database from the production identity.
It was not used as a proxy for production.

### Repository-defined production target

`/.github/workflows/migrate-staging-to-production.yml` pins the production endpoint to
`ep-sweet-cloud-amgue69a.c-5.us-east-1.aws.neon.tech` (or its pooler form) and the
database name to `rhema_farm_os`. That is repository intent, not proof that the current
Vercel runtime variable points there. The runtime identity endpoint
`/api/admin/database-identity` exists and is ADMIN-only, but no production admin session
was available.

## 4. Migration history

The repository on current main contains five migrations:

1. `20261212000000_init`
2. `20261212010000_stock_movement_division`
3. `20261222021706_aquaculture_cohort_operations`
4. `20261224194724_historical_reconstruction_import`
5. `20261224204355_archive_source_locators`

The task reports that production `_prisma_migrations` contains only:

1. `20261212000000_init`
2. `20261212010000_stock_movement_division`

This was not independently reverified because live production SQL access is blocked.
It is consistent with the reported missing archive schema and with the exact
`AquacultureIncident.cohortId` error reproduced locally against a two-migration baseline.

## 5. Actual archive schema status

Reported and reproduced production-baseline state:

| Object group | Expected on current main | Reported production | Reproduced on disposable two-migration baseline |
|---|---|---|---|
| `HistoricalImportBatch` | Present | Absent | Absent |
| `HistoricalImportItem` | Present | Absent | Absent |
| `HistoricalReconstructionRecord` | Present | Absent | Absent |
| `AquacultureCohortRecount` | Present | Absent | Absent |
| `AquacultureInspection` | Present | Absent | Absent |
| `AquacultureFeedingEvent` | Present | Absent | Absent |
| `AquacultureTreatment` | Present | Absent | Absent |
| `AquacultureIncident.cohortId` | Present | Absent | Absent |
| `MortalityRecord.inspectionId` | Present | Absent | Absent |
| `_AquacultureIncidentToMedia` | Present (`CREATE TABLE` in migration 3) | Absent | Absent |
| Public table count | 53 | 45 (inferred from reported two-migration baseline) | 45 |

The disposable baseline was created by applying only migrations 1–2. It produced 45
public tables, matching the table count in the historical staging-to-production workflow.
Applying migrations 3–5 produced 53 public tables: 45 existing tables plus seven explicit
new tables and the `_AquacultureIncidentToMedia` join table.

## 6. Runtime identity and permissions

Not observed for production:

- The PostgreSQL role used by the Vercel runtime.
- The role used for migrations.
- Whether the runtime role is restricted from DDL.
- Whether the migration role has ownership/DDL rights on the public schema.

The repository provides a least-privilege shape: `npm run db:deploy` requires a separate
`MIGRATION_DATABASE_URL`, while the application reads `DATABASE_URL`. The actual
production values and role privileges remain unverified.

## 7. Conclusion

- Production code is on current main `d712da0983fbcf88e57458b9152c377129ddd235`.
- The public alias is healthy and shows working Auth.js plus PR #6 archive routes.
- The production database is missing three migrations, including the aquaculture
  operations migration, which precisely explains the `AquacultureIncident.cohortId`
  failure.
- Live Neon identity, migration ledger, schema state, and role privileges are **verified**
  by read-only preflight run `51675803823`.
- Backup restore verification remains **BLOCKED** because no age private identity is
  configured; see `BACKUP_VERIFICATION_AND_NEON_PREFLIGHT.md`.
