# Product revision identity — Rhema Farm OS

Status of this document: **implementation record for a read-only probe**. It is not an
acceptance record and not a deployment record. Nothing here is `ACCEPTED`, `DELIVERED` or
`COMMISSIONED`.

| Field | Value |
| --- | --- |
| Route | `GET /api/version` |
| Schema | `arkadia.product.version/v1` |
| Implementation | `src/app/api/version/route.ts`, `src/lib/integration/arkadia/revision.ts`, `src/lib/integration/arkadia/version-report.ts` |
| Verified over HTTP by | `.github/workflows/ci.yml`, step *Verify the revision probe over HTTP* |
| Peer implementation | Media OS `church-media-os`, same schema; platform `Arkadia`, `kernel/revision_identity.py` |

---

## 1. The question this answers

Before this probe, a running Farm OS could be observed but not **identified**. `/api/health`
reports liveness and database reachability; `/api/integration/arkadia/health` reports configuration
state. Neither names the commit serving the request.

That made a whole class of claim unprovable. "Production is running revision X" could not be checked
against a deployment, so the programme's integration gate (G6, deployed leg) and commissioning gate
(G10) had no observable to close against — for any amount of work, on either product.

`GET /api/version` answers exactly one question: **which revision is this process built from?**

## 2. The contract

```json
{
  "schema": "arkadia.product.version/v1",
  "service": "rhema-farm-os",
  "product_id": "rhema-farm-os",
  "read_only": true,
  "source_revision": "3926c38c86f3f7c2010848255376cc68a3c866bb",
  "revision_source": "RENDER_GIT_COMMIT",
  "revision_conflict": false,
  "revision_sources": {
    "RHEMA_FARM_OS_SOURCE_REVISION": { "classification": "absent", "value": null, "description": "absent (no value supplied)" },
    "RENDER_GIT_COMMIT": { "classification": "revision", "value": "3926c38c…", "description": "valid revision identifier" }
  },
  "metadata_present": true,
  "verification_note": "Revision metadata is necessary evidence of source-to-runtime consistency; it is not proof of correct application behaviour and is not deployment acceptance."
}
```

Three properties are contractual, not incidental:

1. **It reads no database.** Identity must stay answerable while Postgres is unreachable. A probe that
   fails when the database is down cannot distinguish "wrong revision" from "database down".
2. **It always answers `200`.** An absent revision is a valid *report*, not a server error. A non-200
   would make an observability query look like an outage.
3. **It reads an allowlisted set of variables only.** No environment dump, so no credential, token or
   unrelated configuration can leak through it.

## 3. Classification, and why absence is never smoothed

The single definition lives in `revision.ts` and mirrors the platform's, so the two sides cannot
disagree about what "absent" means:

| Class | Meaning |
| --- | --- |
| `revision` | 7–40 hexadecimal characters — a usable Git identifier |
| `absent` | nothing supplied (empty or unset) |
| `placeholder` | an explicitly documented "no value" token (`n/a`, `unknown`, `tbd`, `placeholder`, …) |
| `invalid` | something supplied that is not a Git identifier — a branch name, a tag, a truncated SHA |

`absent`, `placeholder` and `invalid` are all **unavailable evidence**. None may be scored as a match
against a source revision. This is the rule that stops `N/A` from being reported as present metadata
and then escalated into a false "deployment drift".

Two valid sources that disagree set `revision_conflict: true`. One valid and one unusable source is
precedence, not conflict.

Variable precedence:

```
RHEMA_FARM_OS_SOURCE_REVISION   (product-specific, baked build argument)
RENDER_GIT_COMMIT               (provider-injected commit)
VERCEL_GIT_COMMIT_SHA
GIT_COMMIT
GIT_SHA
SOURCE_VERSION
```

Precedence is not authority. Consulting a provider variable grants that deployment no canonical
standing; it exists so the probe reports the truth wherever the process actually runs.

## 4. Operator procedure

**Determine what a deployment is running**

```bash
curl -fsS https://<farm-host>/api/version | jq '{source_revision, revision_source, metadata_present}'
```

- `metadata_present: true` — the deployment names its revision. Compare `source_revision` with the
  revision you believe is deployed.
- `metadata_present: false` — the deployment **cannot** be identified. This is the finding, not an
  error: set `RENDER_GIT_COMMIT` (or bake `RHEMA_FARM_OS_SOURCE_REVISION`) and redeploy.

**Compare a deployment to a source checkout**

```bash
test "$(curl -fsS https://<farm-host>/api/version | jq -r .source_revision)" = "$(git rev-parse HEAD)"
```

A match is **necessary** evidence of source-to-runtime consistency. It is not proof the application
works, and it is not deployment acceptance.

## 5. How CI proves it

`.github/workflows/ci.yml` builds the application, then starts **two** real servers and asserts over
HTTP:

1. with no revision configured → `metadata_present: false`, `source_revision: "unknown"` (absence is
   reported, not invented);
2. with `RENDER_GIT_COMMIT` set to the commit GitHub checked out → `source_revision` equals that
   commit and `revision_source` is `RENDER_GIT_COMMIT`.

`scripts/verify-revision-probe.mjs` is the verdict. It also asserts status `200`, `no-store`, the
schema and the product id.

The two runs use **different ports** deliberately. `npm start` spawns a child process, so killing the
npm wrapper leaves the server alive; a second run on the same port would be answered by the first
process and would report absence where a revision was expected. That failure was measured on the
first version of this step, and `tests/unit/revision-probe-wiring.test.ts` now refuses a workflow
that shares one port between the runs or that treats "something answers the port" as readiness.

## 6. What this does not do

- **No deployment.** This is repository source; no host was contacted.
- **No parity claim.** A reported revision is not a working application.
- **No signature verification.** The token leg still needs a credential decision.
- **No effect on the adapter.** Revision identity is deployment metadata; it does not widen the
  read-only adapter's authority, which remains proven separately.
