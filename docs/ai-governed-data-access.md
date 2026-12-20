# Governed AI data access

Rhema Farm OS now exposes a governed remote MCP boundary for Claude, ChatGPT and other compatible clients. The authenticated human account is always the actor. The AI platform is recorded only as the client/source.

This document covers the implemented model, the tools, the client connection flow, the deployment steps and the test evidence. Production migration, production permission changes and production deployment were **not** executed.

## Architecture

```
Claude / ChatGPT / other MCP clients
        ↓  HTTPS + OAuth 2.1 bearer token
Remote MCP gateway: /api/mcp
        ↓  token + principal resolution
Rhema authentication and authorization
        ↓  existing services and business validation
Prisma transaction + AuditEvent
        ↓
Neon PostgreSQL
```

The gateway exposes application capabilities, never SQL or database credentials.

## Identity model

- The OAuth access token identifies a `User` and an `Organisation`. It also carries the client id, grant id, scopes and a unique request id.
- `resolveAiPrincipal()` verifies the token signature, issuer, audience and expiry, then reloads the `AiOAuthGrant`, user, client and organisation from the database. A token whose user, organisation or grant no longer matches is rejected.
- A user-supplied `actorId` or `userId` argument is rejected. The tool layer never uses it as identity.
- `Actor` now carries `orgId` for real sessions and AI principals. Division access checks reject a division that belongs to another organisation.
- The OAuth client id is stored as an authoritative source label such as `ai:client:rhema_...`. The client display name and the optional `AI_TRUSTED_CLIENT_IDS` list are audit metadata only and never grant permission. The AI platform is never written to `AuditEvent.actorId`.

## Permission model

No new role was created. Roles are unchanged:

| Person | Role | AI write grant |
| --- | --- | --- |
| Prestige | `ADMIN` | Explicit `ai:data:write` |
| Praise | `OPERATIONS_MANAGER` | Explicit `ai:data:write` |
| Daddy | `EXECUTIVE` | None, and cannot receive one |

`AiAuthorization` is the explicit, revocable per-user grant. It is separate from the user's role and from the OAuth connection (`AiOAuthGrant`). Revoking the authorization does not change the role or the password.

Every AI-originated write must pass all of these checks:

1. Valid access token and active human account.
2. Valid organisation membership.
3. Active `AiAuthorization` containing `ai:data:write` (and, at commit time, still active).
4. The token and the OAuth connection both carry `ai:data:write`.
5. The existing role capability permits the business operation (`ops:write`, `sales:write`, `finance:write`, etc.).
6. The existing division/resource permission permits the operation.
7. The service layer's business validation passes.
8. For bulk/import operations, a valid human confirmation exists.

`evaluateAiWrite()` is the pure rule. `assertAiWrite()` applies it on the gateway. `commitPendingOperation()` re-checks the grant and each operation's role capability at commit time, so a grant revoked after confirmation still blocks the write.

`EXECUTIVE` is rejected before any other grant check. `grantAiAuthorization()` also refuses to create an `AiAuthorization` for an `EXECUTIVE` user. The admin UI hides the grant control for that role.

## OAuth and discovery

Implemented endpoints:

- `GET /.well-known/oauth-authorization-server` — authorization server metadata.
- `GET /.well-known/oauth-protected-resource` — protected resource metadata for `/api/mcp`.
- `POST /api/oauth/register` — dynamic client registration. Redirect URIs must be HTTPS (loopback HTTP is allowed for development), and must not contain a fragment.
- `GET /oauth/authorize` — human consent page. Requires a signed-in session; it shows the requesting client and whether the account has an AI-write grant.
- `POST /api/oauth/authorize` — session-authenticated JSON consent endpoint used by native clients and acceptance tests. It rejects cross-origin browser requests.
- `POST /api/oauth/token` — authorization-code exchange with PKCE S256, plus refresh-token rotation.
- `POST /api/oauth/revoke` — revokes an access or refresh token.

Access tokens are HMAC-SHA256 JWTs signed with `AI_TOKEN_SECRET` (or `AUTH_SECRET` as a fallback). The issuer and audience are derived from `AI_PUBLIC_BASE_URL` (or `AUTH_URL`). The audience is `${base}/api/mcp`.

Authorization codes expire after 5 minutes and are single-use. Access tokens expire after 15 minutes. Refresh tokens expire after 30 days and rotate on use.

## Tools

Read and search:

- `rhema_whoami`
- `rhema_list_records`
- `rhema_get_record`
- `rhema_validate_change`
- `rhema_get_audit_evidence` (requires `audit:read`)

Single writes:

- `rhema_create_record`
- `rhema_update_record`

Governed bulk workflow:

- `rhema_prepare_bulk_operation`
- `rhema_get_pending_operation`
- `rhema_confirm_pending_operation`
- `rhema_cancel_pending_operation`
- `rhema_get_operation_status`

Excel import:

- `POST /api/ai/imports` (authenticated upload; session or bearer)
- `rhema_inspect_import`
- `rhema_prepare_import`
- `rhema_import_status`

There is no generic SQL tool and no delete tool. Destructive bulk replacement is not exposed.

## Human confirmation

`rhema_prepare_bulk_operation` and `rhema_prepare_import` validate the request, resolve existing records, build create/update/skip/error counts and before/after rows, and persist an `AiPendingOperation` with:

- the authenticated human and organisation,
- the AI client and grant,
- an immutable preview hash,
- an expiry,
- a review URL.

The human opens `/ai/pending/<id>`, inspects the preview and confirms through the normal signed-in application. Confirmation:

- is bound to the owner and cannot be transferred,
- is one-time and cannot be reused,
- expires after 10 minutes,
- records `confirmedById` and an `ai.operation.confirm` audit event.

The AI client commits with `rhema_confirm_pending_operation`. The server independently re-checks the owner, organisation, client, confirmation, expiry, supplied preview hash, recomputed preview hash and current AI-write authorization. The status transition is a conditional `updateMany`, so two concurrent commits cannot both succeed. A committed operation replays its stored result without writing again.

## Excel import

`POST /api/ai/imports` accepts a multipart workbook, an entity name and an optional idempotency key. The original workbook is stored under `IMPORT_ROOT` with a random key and a SHA-256 hash. The database records the original filename, size, hash, sheet, row numbers and raw/normalised row values.

`rhema_inspect_import` returns sheet names and headers. `rhema_prepare_import` maps columns, validates types and required fields, checks division and foreign-key references, detects duplicates and existing-record conflicts, and builds the preview. `rhema_import_status` returns the batch status, counts, row outcomes, provenance and audit events.

The commit is transactional. Approved creates/updates commit together; an error rolls the whole batch back and leaves the confirmation usable. Invalid rows are reported before commit and are never invented or silently replaced. Re-uploading with the same idempotency key returns the existing batch and does not create a second import.

`exceljs` was added to `package.json` for workbook parsing. No other runtime dependency was added.

## Audit

Every successful mutation writes audit events in the same transaction:

- the existing service event (`animal.create`, `animal.update`, `finance.transaction.create`, ...),
- an AI event (`ai.write.create`, `ai.write.update`) for single writes,
- `ai.operation.prepare`, `ai.operation.confirm`, `ai.operation.commit` for governed operations,
- `ai.import.stage`, `ai.import.prepare` for imports.

The audit context contains the human `actorId`, `orgId`, division scope where applicable, AI client id/name, source (`ai:client:<client_id>`), request id, operation id, import batch id, confirmation id and before/after values. Tokens, passwords and secrets are never logged.

If audit persistence fails, `withAudit()`/`recordAudit()` and the business mutation share one transaction, so the mutation rolls back. The atomicity suite proves this with a PostgreSQL trigger that rejects `AuditEvent` inserts.

## Client connection

### Claude

1. In the Claude client, add a remote MCP server with URL `https://<rhema-host>/api/mcp`.
2. Complete the OAuth flow. Sign in with the individual Rhema account, not a shared account.
3. Approve the connection. Read access follows that account's role and divisions.
4. For writes, an administrator must first grant `ai:data:write` on `/admin/ai`.

### ChatGPT

1. Use a ChatGPT workspace/client that supports remote MCP connectors and OAuth.
2. Add `https://<rhema-host>/api/mcp` as the connector URL.
3. Complete the same OAuth flow with the individual Rhema account.
4. Approve the connection. The same permission model applies; there is no ChatGPT-specific permission system.

Remote MCP/connector availability and UI wording vary by plan and release. If a client cannot complete OAuth 2.1 with PKCE, use another compatible MCP client. The server boundary is identical.

The public connection page is served at `/docs/ai-connections`.

## Security hardening added in this review

- Consent scope handling: the server intersects requested scopes with the account's allowed scopes. A read-only request cannot silently become a write connection. Re-consent revokes older authorization codes, refresh tokens and access tokens for that connection.
- Access tokens are recorded in `AiAccessToken`; every request rejects a missing, revoked or expired record, not only a valid JWT signature.
- `POST /api/oauth/revoke` accepts access and refresh tokens with an optional `token_type_hint`; unknown tokens return 200 per RFC 7009, while missing tokens and unsupported hints return 400.
- Administrators can revoke one AI connection without changing the human's role or password.
- Request bodies are bounded before parsing: 1 MiB for JSON, 64 KiB for OAuth form posts, 2 MiB for MCP, and the configured upload limit for multipart imports. Route-handler multipart bodies are capped at `AI_IMPORT_MAX_BYTES` + 2 MiB, and oversized or malformed multipart uploads return a controlled 413/400 instead of an unhandled server error.
- Workbooks pass a ZIP preflight before ExcelJS inflates them: ZIP64, encrypted entries, path traversal, excessive entry counts, per-entry expansion and total expansion are rejected. Worksheet row and column limits are enforced during parsing.
- Organisation scoping covers shared master data, audit reads and operational/sales records: `Supplier`, `Ingredient`, `Recipe`, `Customer`, `AuditEvent`, `Asset`, `Product`, `FinishedGood`, `StockMovement` and `Transaction` are filtered by the actor's organisation. Cross-organisation reads return not found or forbidden.
- New records with a null division are still owned by the authenticated actor's organisation; a client cannot choose the owning organisation. Cross-organisation foreign keys (for example a product linked to another organisation's finished stock) are rejected.
- Single-record reads apply the same relationship sanitisation as collection reads. A visible finished good no longer exposes a product from an invisible division, and finance transactions do not expose invisible customer, supplier, order or reversal identifiers.
- Finance review and reversal responses use the same transaction sanitiser as list/get. Reversal rejects a source transaction with an inaccessible customer, supplier, order or incompatible order division before any mutation; a rejected reversal creates no transaction and no successful audit event.

## Null-division read policy

Null division is not one universal visibility rule. The domain meaning and existing write paths determine the read policy:

| Resource | Meaning of null division | Read/write policy |
|---|---|---|
| `Asset` | Organisation-wide shared asset. `createAsset` permits an asset with no division and no location; the existing workflow uses these for shared/church assets. | Visible to any organisation member with `ops:read` when its location is null or in a visible division. A location in another division hides the asset from both filtered and unfiltered lists. `getAsset`, `listAssets`, `updateAsset` and AI retrieval apply the same location rule. |
| `FinishedGood` | Unassigned or legacy stock. `completeBatch` always creates a division-bound finished good; a null-division finished good is not treated as a shared stock pool. | Visible only to an actor with organisation-wide access. Division-scoped list, get and AI retrieval treat it as not found. There is no finished-good update endpoint in this repository. Historical rows are retained unchanged, not reassigned. |
| `Transaction` | Organisation-wide finance. `createTransaction` now permits a null division only for an actor with organisation-wide finance access. | Organisation-wide actors may list, get, review and reverse it. Division-scoped finance users do not see it in lists and receive not-found on direct get, review or reversal. Historical rows are retained unchanged, not reassigned. |

A null-division asset with a foreign-division location is still hidden. A null-division finished good or transaction is never widened to a division-scoped actor merely because its `orgId` matches.

## Task-assignee policy

A task is actionable work in a division. Completion requires `WRITE` division access (`completeTask` calls `assertDivisionAccess(..., "WRITE")`) and rejects read-only `EXECUTIVE` accounts. Therefore an assignee must be an active member of the same organisation **and** hold `WRITE` access to the task's division. `ADMIN` remains eligible through organisation-wide access; read-only `EXECUTIVE` is not.

- `createTask` rejects an assignee without that access, including a read-only `EXECUTIVE`.
- Imported tasks apply the same check during preparation.
- `listTasks`, `getTask`, AI task retrieval and operational summaries hide `assignedToId` when the stored assignee is inactive, in another organisation, read-only or otherwise lacks write access to the task's division.
- Historical task rows are retained. An existing assignment to a read-only executive is treated as ineligible and is not silently reassigned or deleted.
- No task update endpoint exists in this repository; if one is added, it must use the same policy.

## Database writer trust boundary

The repository uses Prisma from the Next.js server and a small set of operator scripts. The AI gateway never receives a database credential; it calls the same application services as the web UI. The current repository does not contain database triggers, and `DATABASE_URL` is used by the application, migrations and operator scripts.

This implementation uses **trusted-writer architecture (option B)**, not database triggers:

- Runtime web and MCP traffic must use a dedicated application role with `CONNECT`, schema `USAGE`, and `SELECT`/`INSERT`/`UPDATE`/`DELETE` on application tables and sequences. It must not have `CREATE`, `ALTER`, `DROP`, `TRUNCATE`, role administration or table ownership.
- Migrations and ownership reconciliation must use a separate migration/operator role with DDL rights. That credential must not be present in the application runtime environment.
- Backup and restore must use a separate backup role with only the privileges required for `pg_dump`/`pg_restore`; it must not be the application role.
- `scripts/reconcile-legacy-ownership.ts` and `scripts/cleanup-imports.ts` must run only with the operator credential and the existing target guard. They must not be exposed to the AI gateway or to ordinary application requests.
- Neon role and network configuration must be verified separately with read-only evidence before production. This repository does not claim that production roles are already separated.

Verification checklist before production:

1. `SELECT current_user` in the application runtime returns the application role, not the owner or migration role.
2. The application role cannot `CREATE`, `ALTER`, `DROP`, `TRUNCATE` or grant roles.
3. The application role can perform the required CRUD operations but cannot change table ownership.
4. The migration role can apply migrations and is absent from runtime secrets.
5. Backup/restore uses its own credential and does not modify application data.
6. The AI gateway has no `DATABASE_URL` or database secret in its environment beyond the application runtime credential.
7. Direct database writers are prohibited by policy and monitored; the application service layer remains the only supported runtime writer.

**Residual risk:** without triggers, a service bug or an authorised direct writer can still create a relationship that violates the application checks. The trusted-writer architecture reduces that risk to credential and code control; it does not make malformed rows impossible at the database layer. This residual risk must be accepted explicitly or replaced with tested triggers in a later change.

## Environment variables

See `.env.example`. Relevant values:

- `DATABASE_URL` — PostgreSQL connection string for the runtime application role. Production must use a dedicated CRUD-only role; migration, reconciliation and backup/restore credentials must be separate and must not be present in the runtime environment.
- `AUTH_SECRET` — NextAuth session secret; also the fallback token secret.
- `AUTH_URL` — public application origin.
- `AI_TOKEN_SECRET` — dedicated AI token signing key, at least 32 characters. Recommended in production.
- `AI_PUBLIC_BASE_URL` — public origin used in OAuth metadata; defaults to `AUTH_URL`.
- `IMPORT_ROOT` — workbook storage directory; defaults to `./storage/imports`.
- `AI_IMPORT_MAX_BYTES` — upload limit; default 10 MiB.
- `AI_IMPORT_MAX_ROWS` — row limit; default 5000.
- `AI_IMPORT_MAX_COLUMNS` — worksheet column limit; default 200.
- `AI_IMPORT_MAX_UNCOMPRESSED_BYTES` — total ZIP expansion limit; default 100 MiB.
- `AI_IMPORT_MAX_ZIP_ENTRIES` — archive entry limit; default 2000.
- `AI_IMPORT_MAX_ENTRY_UNCOMPRESSED_BYTES` — per-entry expansion limit; default 50 MiB.
- `AI_TRUSTED_CLIENT_IDS` — optional comma-separated first-party client ids for audit context; display only, never authorization.
- `IMPORT_STAGING_MAX_AGE_HOURS` — age in hours before `npm run imports:cleanup` deletes an abandoned staged or failed import; default 24.
- `ALLOW_NON_LOCAL_RECONCILE` — set to `1` only after reviewing the target before running `db:reconcile-ownership` against a non-local database.
- `MEDIA_ROOT` — existing media storage; unchanged.

No secret values are committed.

## Deployment and migration

The migrations are, in order:

1. `prisma/migrations/20261212000000_init`
2. `prisma/migrations/20261212010000_stock_movement_division`
3. `prisma/migrations/20261217014018_ai_governance`
4. `prisma/migrations/20261217050000_ai_governance_security`

`20261217014018_ai_governance` adds the AI authorization, OAuth, pending-operation and import tables. `20261217050000_ai_governance_security` adds access-token records, organisation ownership for shared master data, and the CR05 relationship checks and `orgId` columns for assets, products, finished goods, stock movements and transactions. Each migration runs in its own transaction; a failure leaves no partial columns, tables or ownership changes from that migration. There is no `20261217060000_org_ownership` migration.

Production runbook (not executed by this repository):

1. Take and verify a backup with the separate backup credential.
2. Confirm the target with `assertSafeDatabaseTarget` and the deployment target guard. Do not bypass the guard for production.
3. On a disposable copy or staging database, run `npx prisma migrate status` and `npx prisma migrate diff` and confirm the expected migration set.
4. If the database has more than one organisation, complete the reconciliation dry-run and review its report before applying any mapping.
5. Apply the four migrations in the order above with the migration credential, not the application runtime credential.
6. Verify post-migration row counts, audit writes, `/api/health`, the expected application role, and that no account role or password changed.
7. Remove the temporary reconciliation table only after a successful migration and a reviewed report.
8. Grant `ai:data:write` only through the explicit admin flow after separate production approval. Daddy must never receive it.
9. Do not run production imports, production data modification or production deployment as part of a review or test run.

## Legacy ownership reconciliation

When a database has more than one organisation, the migrations refuse to guess an owner. Resolve every ambiguous row first, then re-run the migration. The supported mechanism is the temporary `_LegacyOrgMapping` table and the `db:reconcile-ownership` command. The table is created by the command and is not part of the application schema.

1. Start from a backup or a disposable copy.
2. Create a JSON file with one entry per ambiguous row. Supported tables are `Supplier`, `Ingredient`, `Recipe`, `Customer`, `AuditEvent`, `Asset`, `FinishedGood`, `Product`, `StockMovement` and `Transaction`.

```json
{
  "mappings": [
    { "table": "Supplier", "id": "sup_legacy_1", "orgId": "org_alpha" },
    { "table": "Customer", "id": "cus_legacy_9", "orgId": "org_beta" }
  ]
}
```

3. Run the preflight. It validates the organisation, record and relation consistency, reports unresolved and conflicting rows, and rolls back all writes:

```bash
npm run db:reconcile-ownership -- --file ./legacy-ownership.json
```

4. If the report is `"status": "ok"`, apply the mapping. Conflicting mappings are rejected; existing mappings are never silently replaced:

```bash
npm run db:reconcile-ownership -- --file ./legacy-ownership.json --apply
```

5. Run `npx prisma migrate deploy` (or apply the four migrations in order in a disposable environment). The migration applies the mapping to any row that is still null, then re-checks every cross-organisation relation. It aborts with the affected primary keys rather than assigning a guess.
6. After a successful migration, remove the temporary table:

```bash
npm run db:reconcile-ownership -- --cleanup --apply
```

The command refuses to run against a non-local database unless `ALLOW_NON_LOCAL_RECONCILE=1` is set after review; it never prints secrets. The migrations also reject cross-organisation asset locations, products and finished stock, order customers, production batches, order items, daily reports, animal locations, payments and deliveries.

For a disposable or staging database only:

```bash
# Review the migration first.
npx prisma migrate deploy
npx prisma generate
npm run build
```

Then:

1. Set `AI_TOKEN_SECRET` to a new random value of at least 32 characters.
2. Set `AI_PUBLIC_BASE_URL` to the public HTTPS origin.
3. Ensure `IMPORT_ROOT` is writable by the application and is not inside the public web root.
4. Grant `ai:data:write` only to the named individuals who need it. Do not grant it to `EXECUTIVE`.
5. Sign in as each person and approve their own AI connection.
6. Run a read-only smoke test, then a single confirmed test write in a non-production database.
7. Schedule `npm run imports:cleanup` to delete abandoned staged or failed import batches older than `IMPORT_STAGING_MAX_AGE_HOURS` (default 24). The original workbook is preserved until its batch is committed; committed batches are never deleted by this command.

Do **not** run these steps against production until the implementation and test evidence have been reviewed and a separate production approval is given. This change does not modify production accounts, passwords, permissions, secrets, OAuth configuration or records.

## Test evidence

Executed in the implementation workspace against a disposable PostgreSQL database:

| Command | Result |
| --- | --- |
| `npx tsc --noEmit` | Pass |
| `npm run test:unit` | 17 passed, 0 failed |
| `npm run test:migration` | 31 passed, 0 failed |
| `npm run test:atomic` | 9 passed, 0 failed |
| `npm run test:e2e` | 43 passed, 0 failed (22 AI governance/read-boundary + 21 existing workflow/regression) |
| `npm run test:backup` | 14 passed, 0 failed |
| `npm run build` | Pass |

The AI end-to-end suite proves:

- Prestige, Praise and Daddy resolve to the correct human id through both Claude and ChatGPT.
- Prestige and Praise create and update records through Claude and ChatGPT; Praise also writes through a third client (Gemini).
- The persisted `createdById` is the human, and the audit `source` is `ai:client:<client_id>` for the originating client.
- Daddy can read but cannot create, update, bulk prepare, confirm, delete or impersonate another actor. His role remains `EXECUTIVE` and he has no `AiAuthorization`.
- Fabricated `actorId`/`userId` arguments are rejected.
- Invalid tokens, inactive users, revoked access tokens, revoked connections and revoked grants are denied.
- A read-only consent request stays read-only for Prestige and Praise; re-consent invalidates tokens issued under the old scope.
- Cross-organisation reads and writes are denied for animals, suppliers, ingredients, customers, recipes, audit events, products, assets, finance transactions, finished goods and stock movements. A null-division create is still persisted under the authenticated actor's organisation.
- Division boundaries are enforced when a location or finished stock is referenced. Praise cannot create an asset at an inaccessible location, create a product linked to inaccessible finished stock, move an accessible asset to an inaccessible location, list another division's asset or product, or read it by id. The finished-goods summary is scoped to visible divisions.
- Single-record reads agree with collection reads: finished-good product identifiers, finance customer/supplier/order/reversal identifiers, animal order-item product/cohort identifiers and task assignees are hidden when their division or organisation is not visible. Null-division assets, finished goods and transactions follow the documented per-resource policy, and task assignees require write access to the task division.
- Removing `ai:data:write` narrows the active connection and revokes its access and refresh tokens, so a previously issued write token cannot be refreshed.
- Oversized multipart imports return 413 before any batch is created.
- Praise cannot read recipes or finance, cannot create finance records, cannot create divisions and cannot write outside his divisions.
- Bulk operations require a human confirmation, cannot be transferred, expire, reject a changed preview and do not commit twice.
- Excel rows are validated before commit; duplicates and existing records are detected; the original workbook hash matches the stored file; a duplicate upload is idempotent.
- An audit insert failure rolls back the business mutation and leaves the confirmation usable.

## Files

Created:

- `src/lib/services/ai.ts` — authorizations, OAuth grants/tokens, pending operations, commit and status.
- `src/lib/services/imports.ts` — workbook staging, preparation and transactional import.
- `src/lib/ai/auth.ts`, `config.ts`, `tokens.ts`, `protocol.ts`, `tools.ts`, `entities.ts`, `import-specs.ts`, `workbook.ts`, `zip.ts`, `import-storage.ts`.
- `src/app/api/mcp/route.ts`, `src/app/api/oauth/*`, `src/app/api/admin/ai-authorizations/*`, `src/app/api/admin/ai-connections/[grantId]/route.ts`, `src/app/api/ai/*`, `src/app/well-known/[...path]/route.ts`.
- `src/app/oauth/authorize/page.tsx`, `src/app/ai/pending/[id]/page.tsx`, `src/app/admin/ai/page.tsx`, `src/app/docs/ai-connections/page.tsx`.
- `src/app/actions/ai.ts`.
- `prisma/migrations/20261217014018_ai_governance/`, `prisma/migrations/20261217050000_ai_governance_security/`.
- `tests/unit/ai-governance.test.ts`, `tests/unit/workbook-limits.test.ts`, `tests/migration/org-migration.test.mjs`, `tests/migration/mapping-command.test.mjs`, `tests/e2e/ai-governance.test.mjs`.
- `scripts/reconcile-legacy-ownership.ts`, `scripts/cleanup-imports.ts`.

Changed:

- `prisma/schema.prisma` — AI models and enums.
- `src/lib/audit.ts` — transaction-aware audit context and fallback.
- `src/lib/transaction.ts` — shared transaction/ambient context.
- `src/lib/permissions.ts`, `src/lib/session.ts`, `src/lib/access.ts` — `orgId` on the actor and organisation-aware division checks.
- `src/lib/services/animals.ts`, `common.ts`, `summary.ts`, `assets.ts`, `feed.ts`, `finance.ts`, `reports.ts`, `sales.ts` — organisation scoping for operational, feed, finance and sales records, task assignee policy and null-division read policy.
- `src/lib/ai/entities.ts` — organisation-scoped single-record reads, division-scoped product, asset, batch and finished-good reads, and sanitised finance/animal/task relationships.
- `src/lib/services/assets.ts`, `sales.ts`, `summary.ts` — division-scoped asset locations, products, finished stock, orders and finished-goods summaries.
- `src/lib/services/imports.ts` — validates a workbook before staging, validates task assignees, marks failed inspections and supports abandoned-batch cleanup.
- `next.config.ts` — route-handler multipart body cap in addition to the existing `.well-known` rewrite.
- `src/app/actions.ts`, `src/app/login/page.tsx` — safe post-login return to the consent page.
- `src/app/admin/page.tsx` — link to AI access.
- `next.config.ts` — `.well-known` rewrite.
- `package.json`, `package-lock.json` — `exceljs`.
- `.env.example`, `tests/unit/audit-coverage.test.ts`, `tests/atomicity/audit.test.ts`, `tests/e2e/harness.mjs`.

## Unresolved limitations

- Shared master data (`Supplier`, `Ingredient`, `Recipe`, `Customer`), `AuditEvent`, `Asset`, `Product`, `FinishedGood`, `StockMovement` and `Transaction` now carry an organisation owner and are scoped in reads, writes and imports. `AuditEvent.orgId` remains nullable for client-registration events that have no human actor.
- The org-ownership migration aborts on ambiguous multi-organisation historical data. An operator must supply an explicit mapping before retrying; do not edit the migration to guess an owner. The mapping command and the migration both abort on conflicting or cross-organisation relations.
- The reconciliation command is an operator tool, not an MCP tool. It is intentionally outside the AI gateway and must be run with a reviewed mapping file and a disposable or staging database first.
- The AI grant has two scopes (`ai:data:read`, `ai:data:write`), not per-entity scopes. Per-entity limits come from the existing role, division and service rules.
- OAuth consent is explicit: the server issues only the requested scopes that the account is allowed to hold. Re-consent revokes older codes and tokens for that connection. Access tokens are tracked server-side so revocation takes effect immediately.
- Remote MCP and connector support varies by vendor and plan; the tests exercise the standards-based boundary with real OAuth and MCP calls, not the vendor-hosted UI.
- There is no delete tool and no destructive bulk replacement.
- The consent page and confirmation page require a normal signed-in browser session. There is no email or mobile approval channel.
- Client support for remote MCP connectors varies. The server implements discovery, dynamic registration, authorization code + PKCE and the MCP endpoint; a client that cannot complete that flow cannot connect.
- The acceptance tests drive the real OAuth and MCP gateway with registered clients named Claude, ChatGPT and Gemini. They do not automate the vendor-hosted applications; a live connection still depends on the client completing the standard flow.
- Production activation remains a separate approval. No production migration, account change, import, record change, secret change or deployment was performed.
