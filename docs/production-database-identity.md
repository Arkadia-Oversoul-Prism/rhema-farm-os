# Production database connection identity

## Purpose

Prove which database the deployed application is actually using without exposing
credentials. The check is read-only and ADMIN-only.

## Endpoint

```text
GET /api/admin/database-identity
```

Authorization: an authenticated user with the `user:manage` capability (`ADMIN`).
Unauthenticated requests receive `401`; other roles receive `403`.

Response (no password, user name, token or connection string is returned):

```json
{
  "identity": {
    "database": "rhema_farm_os",
    "schema": "public",
    "role": "…",
    "serverVersion": "…",
    "serverAddress": "…",
    "serverPort": 5432
  },
  "connection": {
    "provider": "neon",
    "host": "ep-….neon.tech",
    "endpoint": "ep-…",
    "pooler": true,
    "region": "…",
    "databaseFromUrl": "rhema_farm_os"
  },
  "databaseMatchesUrl": true,
  "checkedAt": "…"
}
```

The endpoint never returns `DATABASE_URL`, the database user, the password or query
parameters. It sets `Cache-Control: no-store` and `Vary: Cookie`.

## How to compare against the intended Neon target

Expected production identity:

| Item | Value |
|---|---|
| Neon project | `rhema-farm-os-production` |
| Project ID | `round-mud-13038938` |
| Branch ID | `br-hidden-pine-amipdgav` |
| Database | `rhema_farm_os` |

After an authorized deployment of this branch:

1. Sign in to production as an ADMIN.
2. Request `GET /api/admin/database-identity` with the session cookie.
3. Confirm `identity.database` is `rhema_farm_os` and `databaseMatchesUrl` is `true`.
4. Confirm `connection.provider` is `neon`.
5. Compare `connection.endpoint` (the `ep-…` host label) with the endpoint shown for
   branch `br-hidden-pine-amipdgav` in the Neon console. The branch ID is not exposed as
   a PostgreSQL setting, so the endpoint is the reliable comparison.
6. Record `identity.role` in the security register. Do not paste the session cookie,
   connection string or password into tickets or commits.

## Current state (this workspace)

**Unresolved.** The deployed `DATABASE_URL` cannot be observed from this environment:

- No Vercel API token or CLI session is available, so the production alias-to-commit
  binding cannot be queried directly.
- No Neon API key or authenticated SQL session is available.
- The workspace `DATABASE_URL` points to a different, non-production database, not
  `rhema_farm_os`. It was not used and no write was attempted.
- No production credential is present.

Available evidence:

- `main` at `2b59cd69453e193ca283f240ca5e7793fc3e01a2` has a successful Vercel commit
  status with a deployment target URL, timestamped immediately after the merge.
- `GET https://rhema-farm-os.vercel.app/api/health` returns `200` and a fresh timestamp.
- This proves a working deployment and database connection, not the Neon branch.

The diagnostic route closes the software gap. The comparison remains a human action
after an approved deployment.
