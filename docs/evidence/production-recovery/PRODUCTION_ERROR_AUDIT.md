# Production error audit

Audit timestamp: 2026-12-24T21:44:01Z
No production mutation was performed.

## 1. Auth.js `MissingSecret`

### Reported error

```text
MissingSecret: Please define a secret.
```

### Current production evidence

At 2026-12-24T21:39Z, the public production alias returned:

| Probe | Result |
|---|---|
| `GET https://rhema-farm-os.vercel.app/login` | `200`, login page HTML |
| `GET /api/auth/session` | `200`, `null` |
| `GET /api/auth/providers` | `200`, credentials provider |
| `GET /api/auth/csrf` | `200`, CSRF token |
| Root `/` | `307` to `/login`, with Auth.js CSRF/callback cookies |

This is not the behaviour of an Auth.js deployment with a missing secret. The current
production deployment has a usable Auth.js secret configuration. The error is **not
reproducible on the current production alias**.

A local control run of the same build with `AUTH_SECRET`/`NEXTAUTH_SECRET` unset returned
`500` from `/api/auth/session` with the body
`{"message":"There was a problem with the server configuration..."}` and the server log
contained the message `MissingSecret: Please define a secret.` The current production `200`
response is therefore inconsistent with a missing production secret.

### Which deployment generated the reported error?

The exact deployment cannot be established from the evidence available in this
workspace:

- No Vercel API token or CLI session is available; the Vercel API returns `403` with
  `missingToken: true`.
- Vercel deployment pages redirect to login.
- No Vercel runtime logs or build logs are accessible.
- The PR preview deployment for `5f8d790` is protected by Vercel Authentication; every
  probed preview route returned `302` to `vercel.com/sso-api`.

The available deployment sequence is:

| Deployment | Commit | Time | Environment | Evidence |
|---|---|---|---|---|
| PR preview | `5f8d790b50ecf3fe3e7c31cb1837c5caca12340e` | 2026-12-24T21:18:54Z | Preview | Vercel PR comment and commit status; SSO-protected URL |
| Main production | `d712da0983fbcf88e57458b9152c377129ddd235` | 2026-12-24T21:30:27Z | Production alias | Vercel commit status; public production probes |

The most likely explanation is a preview-environment configuration difference:
preview deployments can have different environment-variable scope from production, and
the preview deployment is the only observed deployment that could not be probed because
of Vercel Authentication. This is an inference, **not** a confirmed attribution.

The production deployment should be treated as currently configured correctly for
Auth.js. Preview environment configuration should be audited separately; no environment
variable was changed during this audit.

## 2. Prisma missing `AquacultureIncident.cohortId`

### Reported error

```text
The column `AquacultureIncident.cohortId` does not exist in the current database.
```

### Exact cause

The column is introduced by:

```text
prisma/migrations/20261222021706_aquaculture_cohort_operations/migration.sql
```

```sql
ALTER TABLE "AquacultureIncident" ADD COLUMN "cohortId" TEXT;
ALTER TABLE "AquacultureIncident"
  ADD CONSTRAINT "AquacultureIncident_cohortId_fkey"
  FOREIGN KEY ("cohortId") REFERENCES "FishCohort"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
```

The current application schema and code expect this column. The reported production
migration history contains only migrations 1–2, so migration 3 is absent. This is an
active production code/database mismatch, not a stale application query.

### Independent reproduction

A disposable local database was built with only migrations 1–2. A Prisma query selecting
`AquacultureIncident.cohortId` returned:

```text
ERROR_CODE=P2022
ERROR_MESSAGE=The column `AquacultureIncident.cohortId` does not exist in the current database.
```

This matches the reported message exactly. After applying migrations 3–5, the column is
present and nullable, and the same application E2E path passes.

### Is it resolved by the current deployment?

No. Deploying application code does not add a database column. Current production code
`d712da0` contains the query, while the reported production database is two migrations
behind. The error remains possible on any authenticated page or API path that loads
aquaculture incident data, including the aquaculture operations page, until migration 3
is applied.

## 3. Archive API compatibility

### Public production observations

Without a session:

| Route | Observed |
|---|---|
| `GET /api/archive/packages` | `401 {"error":"Sign in is required."}` |
| `GET /api/archive/records` | `401 {"error":"Sign in is required."}` |
| `GET /archive` | `307` redirect to `/login` |

These are controlled authentication responses. The routes exist in the production build;
they are not `404`.

### Authenticated behaviour

No production session was available. The service checks `ops:read` after
authentication, then queries `HistoricalImportBatch`,
`HistoricalImportItem`, and `HistoricalReconstructionRecord`.

On a disposable database with only migrations 1–2, direct Prisma queries produced:

```text
HistoricalImportBatch_CODE=P2021
HistoricalImportBatch_MESSAGE=The table `public.HistoricalImportBatch` does not exist in the current database.
HistoricalReconstructionRecord_CODE=P2021
HistoricalReconstructionRecord_MESSAGE=The table `public.HistoricalReconstructionRecord` does not exist in the current database.
```

The route wrapper converts non-`ApiError` failures into a safe generic `500` response and
logs the Prisma error server-side. Therefore, with the reported production schema, an
authenticated archive request is expected to fail with `500` even though the
unauthenticated probe correctly returns `401`.

After the complete migration chain was applied to the disposable baseline, archive
tables existed and the E2E archive workflow passed. No archive package was created,
approved, or executed against production during this audit.

## 4. Evidence summary

| Claim | Status |
|---|---|
| Current production Auth.js is missing a secret | **Disproved for current production**; auth endpoints and login are healthy |
| Reported `MissingSecret` came from a specific deployment | **UNVERIFIED**; Vercel logs and deployment API unavailable |
| Missing secret was preview-only | **LIKELY but not proven** |
| `AquacultureIncident.cohortId` error is caused by missing migration 3 | **CONFIRMED by repository SQL + exact local P2022 reproduction** |
| Archive tables are absent from the reported production schema | **Reported; consistent with P2021 reproduction; live DB recheck BLOCKED** |
| Archive API currently returns controlled auth responses | **CONFIRMED unauthenticated** |
| Archive API authenticated behavior is currently broken by schema | **Expected from code + P2021; production authenticated probe BLOCKED** |

## 5. Limitations

- No production database credential, Neon API token, Vercel token, or production user
  session was available.
- No Vercel runtime/build logs were accessible.
- The preview deployment is protected by Vercel Authentication.
- The production database identity and `_prisma_migrations` were not independently read.
- No production route was exercised with an authenticated session, by design of the
  read-only boundary.
