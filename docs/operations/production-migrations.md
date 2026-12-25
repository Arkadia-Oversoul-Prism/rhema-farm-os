# Production database migrations

Rhema Farm OS applies Prisma migrations as part of the Vercel production build.

## Release behavior

- `npm run build` invokes `scripts/production-migrations.mjs` before Prisma Client generation and the Next.js build.
- The migration runner is a no-op unless `VERCEL_ENV=production`. Preview deployments and GitHub CI builds never receive production migration credentials and never run production migrations.
- Production requires the Vercel Production-only secret `MIGRATION_DATABASE_URL`.
- The runner fails closed unless the URL targets the approved direct Neon production endpoint, database `rhema_farm_os`, and dedicated role `rhema_migrator`. Pooled endpoints and application credentials are rejected.
- It runs `prisma migrate deploy`, then `prisma migrate status`. Any failure fails the Vercel build, so an un-migrated application build cannot be promoted to production.

## CI coverage

The validation workflow creates a separate, empty PostgreSQL 16 database and applies the complete checked-in migration chain with `prisma migrate deploy`, then verifies migration status. This catches broken or incomplete migration files before merge.

## Operational safeguards

1. Review every migration SQL file before merging.
2. Take and verify a fresh production backup before a schema-changing release.
3. Prefer additive, backward-compatible migrations. The previous application version may remain live if a build fails after a migration has applied.
4. Never use `prisma db push` in production.
5. Do not run `prisma migrate reset` against production.
6. Treat schema rollback as a separately reviewed forward-fix or recovery operation; Prisma migrations are not automatically reversed.

The production migration URL is a secret and must never be printed, committed, or copied into logs.
