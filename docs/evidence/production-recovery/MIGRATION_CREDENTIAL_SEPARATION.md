# Migration credential separation design

Prepared: 2026-12-24T22:22Z
Scope: design and disposable validation only. No production role or credential was changed.

## 1. Live role inventory

Read-only preflight run `51677370231` queried `pg_roles`, `pg_auth_members`,
`pg_stat_activity`, and object ACLs with `default_transaction_read_only = on`.

| Role | Superuser | CREATEDB | CREATEROLE | Login | Observed purpose |
|---|---:|---:|---:|---:|---|
| `rhema_app` | no | no | no | yes | Application role candidate |
| `rhema_backup` | no | no | no | yes | Backup role candidate |
| `rhema_migrator` | no | no | no | yes | Table owner and migration role |
| `rhema_prod` | no | **yes** | **yes** | yes | Current production/backup credential, over-privileged |
| `neon_service` | no | yes | yes | yes | Neon service role |
| `cloud_admin` | **yes** | yes | yes | yes | Platform administration |

`rhema_prod` is a member of `neon_superuser`, `rhema_app`, `rhema_backup`, and
`rhema_migrator`. This is much broader than a runtime or migration identity needs.

### Schema and database ACLs

```text
schema_acl|public|{pg_database_owner=UC/pg_database_owner,=U/pg_database_owner,rhema_app=U/pg_database_owner,rhema_migrator=UC/pg_database_owner,rhema_backup=U/pg_database_owner}
database_acl|rhema_farm_os|{=Tc/rhema_prod,rhema_prod=CTc/rhema_prod,neon_superuser=CTc/rhema_prod,rhema_app=c/rhema_prod,rhema_migrator=c/rhema_prod,rhema_backup=c/rhema_prod}
```

### Role privilege checks

```text
app_role_privileges|t|t|f|t|t|t|t
backup_role_privileges|t|t|f
migration_role_privileges|t|t|t|t|t
```

Decoded:

- `rhema_app`: database connect, schema usage, **no schema create**, and
  SELECT/INSERT/UPDATE/DELETE on the sampled `AquacultureUnit` table.
- `rhema_backup`: database connect, SELECT on the sampled table, no UPDATE.
- `rhema_migrator`: database connect, schema usage/create, SELECT/UPDATE on the
  sampled table, and ownership of `AquacultureIncident` and `MortalityRecord`.

The roles needed for separation already exist. The missing piece is using them
with separate credentials.

## 2. Runtime identity

`pg_stat_activity` at preflight time showed only the preflight `psql` session as
`rhema_prod`; no application connections were present. The Vercel environment
cannot be read without a Vercel token, so the runtime identity is **not directly
observed**.

The repository currently uses `PRODUCTION_DATABASE_URL` for production tooling,
and that credential authenticates as `rhema_prod`. Do not assume Vercel is using
`rhema_app` until its `DATABASE_URL` is inspected or a production request is
observed under the app role.

## 3. Target separation

| Purpose | Credential | Role | Required privileges |
|---|---|---|---|
| Vercel runtime | `DATABASE_URL` | `rhema_app` | CONNECT, schema USAGE, table DML, sequence usage; **no** CREATE/DDL |
| Prisma migrations | `MIGRATION_DATABASE_URL` | `rhema_migrator` | CONNECT, schema USAGE/CREATE, table ownership, `_prisma_migrations` access |
| Encrypted backups | `BACKUP_DATABASE_URL` | `rhema_backup` | CONNECT and SELECT only |
| Break-glass / platform | separate human-controlled credential | `rhema_prod` or platform role | Not used by the application or scheduled jobs |

Do not revoke `rhema_prod` privileges yet. First confirm the Vercel runtime
identity, every dependent integration, and the recovery path. Then reduce
`rhema_prod` to a break-glass role or remove it from application use.

## 4. Migration command validation

The exact existing script is:

```text
npm run db:deploy
```

which expands to:

```text
DATABASE_URL=${MIGRATION_DATABASE_URL:?MIGRATION_DATABASE_URL is required} prisma migrate deploy
```

A disposable PostgreSQL 16 database was prepared with the first two migrations
and the `_prisma_migrations` rows marked as applied. Existing tables were owned
by a dedicated `rhema_migrator_drill` role. That role had CONNECT and schema
USAGE/CREATE, but **no CREATEDB and no database-level CREATE**.

Command:

```text
MIGRATION_DATABASE_URL="<rhema_migrator credential>" npm run db:deploy
```

Result:

```text
Applying migration `20261222021706_aquaculture_cohort_operations`
Applying migration `20261224194724_historical_reconstruction_import`
Applying migration `20261224204355_archive_source_locators`
All migrations have been successfully applied.
```

Verification:

```text
migrations|5
tables|53
cohort_column|1
```

The disposable app role `rhema_app_drill` could read `AquacultureUnit` but
`CREATE TABLE` failed with `permission denied for schema public`.

This validates the incremental migration path. It does not prove the production
credentials or Neon control-plane settings.

## 5. Required changes — proposed, not applied

1. Add a repository/environment secret `MIGRATION_DATABASE_URL` containing a
   `rhema_migrator` credential. Do not reuse `rhema_prod`.
2. Change the Vercel runtime `DATABASE_URL` to a `rhema_app` credential after
   verifying it can read and write every required table and sequence.
3. Change `BACKUP_DATABASE_URL` to `rhema_backup` after confirming the backup
   workflow still succeeds.
4. Keep `rhema_prod` out of application, migration, and scheduled backup use.
5. Do not revoke `rhema_prod` privileges until the runtime identity and recovery
   path are confirmed. Record the dependency review first.
6. Re-run the disposable migration drill and a restore drill before production.

## 6. Neon recovery capability

No Neon API key, Neon CLI session, or Vercel token is available. The control-plane
API returns `401` without credentials. The live SQL connection exposes the
project/branch/endpoint identity but not the PITR window or restore-point list.

**Neon PITR/restore-point status: BLOCKED.** A human with Neon console/API access
must record:

- The branch's available restore window.
- The exact procedure to restore into a **separate** branch.
- Whether the current plan retains the required window.
- A test restore into a disposable branch, never over production.

The encrypted logical backup remains the independent recovery path, but it is
also not yet restore-tested because the age identity is unavailable.
