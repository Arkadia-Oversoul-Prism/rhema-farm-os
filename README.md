# Rhema Farm OS

A small, mobile-first operating system for Rhema Farms: daily reporting, rabbitry, aquaculture,
canine records, feed production, sales, basic finance, asset ownership and management visibility.

This is a bounded MVP built to the RHEMA-FARM-OS-MVP-001 contract. It is deliberately not a
general agricultural ERP. It does not do crop planning, veterinary diagnosis, IoT control, AI
prediction, WhatsApp automation, payroll, tax accounting, bank integration or automated payments.

## Stack

- Next.js 15 (App Router), React 19, TypeScript
- PostgreSQL 16 (CI pins 16; local development was verified on PostgreSQL 17, which is
  schema-compatible)
- Prisma 6 with versioned migrations
- NextAuth v5 credentials sign-in, Argon2id password hashes
- npm; Node.js 20.9+ (CI uses 22)

## Run locally

```bash
cp .env.example .env          # fill in real values; never commit .env
npm ci
npm run db:deploy             # apply the migration
npm run db:seed               # requires SEED_* credentials; no default passwords
npm run dev
```

Open http://localhost:3000. `GET /api/health` reports database readiness.

The seed creates the organisation, five divisions (Rabbitry, Aquaculture, Canine, Feed Mill,
Farm Shop), locations, a business cash account, a separate personal account, financial
categories, one administrator and one operations manager. It never invents passwords and never
overwrites an existing password.

## Roles

| Role | Purpose | Key rights |
| --- | --- | --- |
| `ADMIN` | Business administrator (Prestige) | Organisation settings, accounts, all divisions, recipes, finance, audit |
| `EXECUTIVE` | Executive oversight (Daddy) | Read operations, sales, finance and reports; verify ownership; no writes |
| `OPERATIONS_MANAGER` | Daily operations (Praise) | Write operational records and sales in assigned divisions; no recipes, no finance |
| `MARKETING` | Customer administration (future, e.g. Jessica) | Customers, products and orders; no operational or financial writes |

Division access is a separate grant (`READ`, `WRITE`, `MANAGE`). Every API route and page checks
capabilities server-side and then checks division access. Hiding a link is never the control.

## Governed AI access

Claude, ChatGPT and other compatible MCP clients can use the remote MCP endpoint at `/api/mcp`.
The signed-in human is always the actor; the AI platform is only the client/source. Writes need an
explicit, revocable `ai:data:write` grant in addition to the existing role and division permissions.
Bulk changes and Excel imports require a human confirmation before commit. The `EXECUTIVE` role can
never receive a write grant.

See [docs/ai-governed-data-access.md](docs/ai-governed-data-access.md) for the architecture, client
connection steps, migration notes and test evidence. The public connection page is
`/docs/ai-connections`.

Recipe access and finance access are explicit per-user flags in addition to role, because
Daddy's formulation is proprietary and the accounts must not be visible to ordinary operational
users.

## Praise's daily workflow

1. Sign in at `/login`.
2. Home shows assigned divisions, open incidents, outstanding balances and follow-ups.
3. Tap **Record today's work**.
4. Pick a division (defaults to the first assigned division), add a short note, optionally a
   photograph, and submit. Only one field is required; the form is not a long questionnaire.
5. Recent reports are listed underneath so Praise can retrieve what he submitted.

Water and power problems are recorded on the aquaculture page as incidents and stay visible on
the home screen until resolved with a note.

## What is implemented

- Organisation, divisions, locations, accounts and division access
- Daily reports with optional photo/PDF evidence and management review
- Rabbitry: individual rabbits, breeds, ownership, breeding events, litters, group stock
- Aquaculture: units, cycles, cohorts, water/pump observations, mortality, incidents and
  resolution, cohort-linked sales
- Canine: individual dogs, ownership and custodian, parentage, health events, litters, reservations
- Feed: ingredients, stock in/adjustments, restricted recipes, batches, consumption, output,
  quality inspection, finished stock and stock movements
- Customers, products, orders (enquiry → reservation → confirmed → paid/partially paid →
  fulfilled/cancelled), payments, deliveries and stock effects
- Finance: business/personal accounts, categories, income/expense register, verification,
  reversals that preserve the original record
- Assets with separate owner, custodian, use authority, evidence and verification status
- Management summary built only from recorded rows, plus an audit trail

## Data integrity

- Orders cannot be fulfilled twice; sold or deceased animals cannot return to stock.
- Stock movements cannot take an ingredient or finished good below zero; batch consumption is
  checked inside a serializable transaction.
- Payments cannot exceed the order total; each payment writes a linked income transaction.
- A transaction can be reversed once, by an opposite entry; the original is never edited or deleted.
- Ownership changes reset verification to `PENDING`; only management can verify, and verification
  requires a note. Church-owned assets are never converted to company ownership automatically.
- Estimated or unverified information stays visibly `PENDING` or `RECORDED`.

## Security

- Argon2id password hashes; eight-hour JWT sessions; middleware requires authentication for pages.
- Server-side capability checks and division scoping on every route.
- Recipes are never returned to unauthorised users, including inside batch responses.
- Media is stored outside the public directory, with random keys, MIME allowlist, size limit and
  an authenticated download route.
- Errors return safe JSON messages; secrets are never logged or bundled.
- Audit events record actor, action, entity, division, timestamp and context.

## Tests

```bash
npm run typecheck
npm run build
npm run test:unit     # role/capability matrix
npm run test:e2e      # real server + real PostgreSQL, acceptance workflows A–I
```

`npm test` runs the build, unit tests and end-to-end suite. The end-to-end suite resets a local
test database, seeds it, starts the production server and signs in through the real NextAuth
flow. It covers the rabbit sale, feed batch, fish cohort, dog record, daily report, permission
boundaries, ownership boundaries, financial integrity and page rendering.

## Backup and recovery

A backup is one self-contained set: `database.dump`, `media.tar.gz`, `metadata.json` and
`checksums.sha256`.

```bash
DATABASE_URL=... MEDIA_ROOT=/var/lib/rhema/media BACKUP_DIR=/var/backups/rhema ./scripts/backup.sh
BACKUP_SET=/var/backups/rhema/rhema-farm-os-<stamp> DATABASE_URL=... MEDIA_ROOT=... ./scripts/restore.sh
```

`backup.sh` fails and removes a partial set if the dump or the media archive cannot be produced.
`restore.sh` verifies every checksum, the metadata format, the dump's readability and the media
archive before it runs any destructive command. It prints the target host and database (never the
password) and requires the database name to be typed. Automated restores also need
`RESTORE_CONFIRM=<database>` and `RESTORE_ALLOW_NON_PROD=1`, and are limited to database names
ending in `_test`, `_restore`, `_scratch` or `_drill`.

The scripts use the `pg_dump`/`pg_restore` binaries that match the server's major version when
they are installed under `/usr/lib/postgresql/<major>/bin`; keep a matching client on the host.
Before extraction, the restore validates every archive entry: absolute paths, parent-directory
traversal, symlinks, hard links and special files are rejected. It verifies both the file count
and the total media bytes against the metadata. It also snapshots the target database first; if
the media swap fails, the database is rolled back and the previous media directory is kept.
`npm run test:backup` exercises the success path and every rejection path against disposable
databases. Store backup sets encrypted, off the application server, and test a restore before
relying on them.

## Deployment

Deployment requires separate human authorisation. When authorised:

1. Provision PostgreSQL 16 and a Node.js host (or a container platform).
2. Set `DATABASE_URL`, `AUTH_SECRET` (32+ random bytes), `AUTH_URL`, `AUTH_TRUST_HOST`,
   `MEDIA_ROOT` (persistent volume) and the `SEED_*` values for the first seed only.
3. Run `npm ci`, `npm run db:deploy`, `npm run db:seed`, `npm run build`, `npm start`.
4. Serve over HTTPS and restrict database network access.
5. Configure scheduled `scripts/backup.sh` runs (database and media) and store the sets off the server.
6. Remove or rotate the seed credentials after onboarding.

Do not deploy to production from this repository without explicit authorisation.

## Known limits

- No email-based password reset or self-service account recovery; the administrator resets
  passwords out of band.
- Media is stored on the local filesystem; a shared object store is needed before running more
  than one application instance.
- A restore snapshots the target database before restoring, so it needs temporary disk roughly
  equal to the database size.
- Financial reports show recorded transactions only; they are not audited statements and do not
  compute profit.
- No SMS, WhatsApp or automatic messaging, by design.
- The feed recipe model records one version per save; it does not yet compare versions.
