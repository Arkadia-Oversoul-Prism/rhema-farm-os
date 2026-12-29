# Arkadia One integration adapter — Rhema Farm OS (read-only, M6)

Status of this document: **implementation record for a read-only adapter**. It is not an
acceptance record and not a deployment record. Nothing here is `ACCEPTED`, `DELIVERED` or
`COMMISSIONED`.

| Field | Value |
| --- | --- |
| Product | `rhema-farm-os` (Rhema Farm OS) |
| Platform | Arkadia One, `/api/platform/v1` |
| Contract consumed | `ARKADIA-PRODUCT-INTEGRATION-CONTRACTS-02` (major version `1`) |
| Mode | **READ ONLY** — no write path exists in this adapter |
| Stage | M6: discovery and mapping proven; governed writes deliberately not implemented |

---

## 1. What "integration" means at this stage

Arkadia One answers two questions and nothing else:

1. **Who is this caller?** `GET /api/platform/v1/me` (verified claims).
2. **Is Farm OS installed in this workspace, and is the caller a member?**
   `GET /me/workspaces` and `GET /organisation-workspaces/{id}/product-installations/rhema-farm-os`.

Farm OS answers a third question itself, from its own tables:

3. **What may this caller read inside the farm?** Divisions, roles and grants.

The platform never tells Farm OS what a person may do inside the farm, and Farm OS never tells
the platform what a person may do in Arkadia. There is no shared credential, no shared database and
no implicit trust: every platform call is a user-delegated `GET` carrying the caller's own token.

Rejection of the alternatives is deliberate:

- **No direct database dependency.** Farm OS does not read Arkadia's store and Arkadia does not
  read `rhema_farm_os`.
- **No shared secret / service account.** A machine credential would let one product act as another;
  CONTRACT-02 §4.2 leaves the machine-credential choice to the platform owner, so it is not invented here.
- **No write.** A read-only adapter cannot corrupt the product that owns the records.

---

## 2. Identity mapping

`mapping.bindVerifiedSubject` binds a platform subject to a Farm user under one rule:

| Condition | Result |
| --- | --- |
| `email_verified !== true`, or no email claim | `401 IDENTITY_UNVERIFIED` — refused **before** any product lookup |
| verified email matches no Farm user | `403 IDENTITY_UNMAPPED` — never auto-provisioned |
| matched Farm user `isActive = false` | `403 IDENTITY_INACTIVE` |
| verified email matches exactly one active user | bound; `binding: "VERIFIED_EMAIL"` |

`User.email` is `@unique`, so a match is unambiguous by schema. A case-insensitive match is
performed (`mode: "insensitive"`) because operators type addresses, not identifiers.

**Known limitation, stated rather than hidden.** An email binding is a bootstrap, not a hardened
link. The follow-on is an explicit `IntegrationIdentityLink(subject_ref, userId)` row created by an
administrator, which removes the dependency on a mutable mailbox. That requires a migration and is
therefore a separate bounded change, not part of this one.

**Roles.** Farm roles map to the universal role vocabulary (`ADMIN → ADMIN`, everything else →
`MEMBER`). The mapping is non-granting: a universal role never confers a Farm capability.
Capabilities reported on the payload are computed by the product's own `hasCapability`, restricted to
read-shaped capabilities (`ops:read`, `sales:read`, `finance:read`, `audit:read`,
`reports:read:all`). The adapter reports no write capability at all.

---

## 3. Organisation, workspace and division mapping

| Farm OS | Universal | Rule |
| --- | --- | --- |
| `Organisation` | `Organisation` | Single-organisation system: the actor's `orgId` |
| Arkadia organisation workspace | `Workspace` | Bound by installation, never by guesswork |
| `Division` | `Resource` | An operating scope **inside** the workspace, not a tenant of its own |
| `User` | `Person` | See §2 |
| `ProductionBatch` / `AquacultureHolding` / `Litter` | `Production` | Projected, not copied |
| `Task` | `Task` | |
| `Asset` | `Asset` | |
| `AuditEvent` | `Event` | Append-only product audit trail |
| `DailyReport` | `Deliverable` | A division's operational report |
| pending asset / snapshot / reconstruction decisions | `Approval` | Visible, not enactable |

### Workspace binding rule

`mapping.resolveWorkspaceBinding` examines the caller's **organisation** workspaces only
(personal workspaces are never a farm tenant):

| Observed | Result |
| --- | --- |
| exactly one organisation workspace with an `ENABLED` installation | `BOUND` |
| none, and the caller has no organisation workspace | `404 WORKSPACE_BINDING_ABSENT` |
| organisation workspace(s) exist but none has an installation | `404 PRODUCT_NOT_INSTALLED` |
| an installation is `SUSPENDED` | `403 PRODUCT_INSTALLATION_SUSPENDED` |
| an installation is `REVOKED` | `404 PRODUCT_NOT_INSTALLED` (revocation stops data) |
| two or more `ENABLED` installations | `409 WORKSPACE_BINDING_AMBIGUOUS` |
| more than 25 organisation workspaces | `409 WORKSPACE_BINDING_AMBIGUOUS` (undecidable inside the bounded fan-out) |
| `?workspace_id=` naming a workspace the caller cannot see | `404 PLATFORM_NOT_FOUND` (concealment) |
| `?workspace_id=` naming a personal or non-active workspace | `404 WORKSPACE_BINDING_ABSENT` |

Because Farm OS is a single-organisation system, two installed workspaces is an ambiguity the
adapter **refuses** rather than resolves by picking the first. Silent selection would cross a tenant
boundary on a guess.

---

## 4. Authorization enforced at the reader

`mapping.divisionScopeFor` decides the scope passed to every read:

- `ADMIN` / `EXECUTIVE` → `null` = every division in the organisation;
- any other role → the `DivisionAccess` grant list;
- **an empty grant list stays `[]`** and is never widened to `null`. The reader then returns nothing.
  This is asserted by two unit controls and one PostgreSQL control.

Every reader receives `{ orgId, divisionIds, limit }`; the Prisma implementation applies both the
organisation relation and the division filter in the query, so scoping is not a post-filter that a
future caller could forget.

Bounded payload: 50 divisions, 25 productions, 50 tasks, 25 assets, 25 events, 25 deliverables,
25 approvals. The adapter never streams a table.

`readApprovals` additionally withholds reconstruction confirmations from division-scoped callers,
because a reconstruction record has no division of its own: reporting it to a scoped caller would
leak a record outside their boundary.

---

## 5. Provenance policy (executable, not documentary)

Every projected record carries
`{ class, confirmation, promotable, basis }`:

- `class` is one of `PRIMARY_SOURCE`, `NORMALIZED`, `PHOTOGRAPHIC_EVIDENCE`, `DERIVED`,
  `RECONSTRUCTED`, `HUMAN_CONFIRMED`, `UNKNOWN`;
- `promotable: false` means a consumer may **not** treat the record as confirmed operational data;
- `basis` records why the class was chosen, so the decision is auditable.

Precedence, highest first:

1. an explicit declared class on the record;
2. an explicit declaration this vocabulary cannot interpret → `UNKNOWN`
   (it stops the classification; a confirmed count must not rescue a record whose provenance the
   product itself declined to name — this rule was added because a PostgreSQL test caught the first
   draft promoting such a record to `PRIMARY_SOURCE`);
3. a reconstruction a human confirmed → `HUMAN_CONFIRMED`, otherwise `RECONSTRUCTED`;
4. a confirming verification (`USER_CONFIRMED`, `INDEPENDENTLY_VERIFIED`, `VERIFIED`) → `HUMAN_CONFIRMED`;
5. photographic evidence → `PHOTOGRAPHIC_EVIDENCE`;
6. `quantityStatus = ESTIMATED` → `DERIVED`; `CONFIRMED` → `PRIMARY_SOURCE`;
7. otherwise `UNKNOWN`.

**Unknown is not zero.** A holding or planned batch with no measurement is projected with
`quantity: null` and `quantityStatus: "UNKNOWN"`. The adapter never substitutes `0`, which would
assert a measurement nobody took. A measured `0` and an unknown quantity are therefore different
payloads, and a test asserts exactly that.

`Approval` records are always `promotable: false`: an approval is recorded, not made. No adapter
surface can enact one.

---

## 6. Endpoints

| Route | Auth | Behaviour |
| --- | --- | --- |
| `GET /api/integration/arkadia/health` | none | configuration only; no outbound request; no credential, token or identity |
| `GET /api/integration/arkadia/discovery[?workspace_id=…]` | `Authorization: Bearer <platform token>` | read-only discovery payload |

Both return `Cache-Control: no-store, max-age=0`. Neither exports `POST`, `PUT`, `PATCH` or `DELETE`.

Failure codes map to HTTP statuses in `failures.ts`; every failure is a machine code, never an empty
success. `PLATFORM_UNAVAILABLE`, `PLATFORM_TIMEOUT` and `PLATFORM_MALFORMED_RESPONSE` stay distinct
from `PRODUCT_NOT_INSTALLED`, so an unreachable platform can never read as "not installed".

---

## 7. Configuration and runbook

```dotenv
# Origin of the Arkadia One deployment, no trailing slash. Never a credential.
ARKADIA_PLATFORM_BASE_URL="https://arkadia-qzu4.onrender.com"
```

| Operation | Procedure | Expected |
| --- | --- | --- |
| Check configuration | `curl -s $FARM/api/integration/arkadia/health` | `status: CONFIGURED` + `platform_origin` |
| Prove discovery | `curl -s -H "authorization: Bearer $TOKEN" $FARM/api/integration/arkadia/discovery` | `integration.read_only: true` |
| Enable | set `ARKADIA_PLATFORM_BASE_URL`, restart | health flips to `CONFIGURED` |
| Disable | unset the variable, restart | every discovery call returns `503 PLATFORM_NOT_CONFIGURED` |
| Platform outage | nothing to do | `503 PLATFORM_UNAVAILABLE` / `504 PLATFORM_TIMEOUT`; no data is served |
| Revoke access to this product | revoke the installation in Arkadia | discovery returns `404 PRODUCT_NOT_INSTALLED`; Farm data is not exposed |
| Remove one person | deactivate the Farm user | `403 IDENTITY_INACTIVE` |
| Reduce a person's divisions | delete their `DivisionAccess` rows | payload shrinks on the next call; no restart |

---

## 8. What is proven, and what is not

Proven in this change (and reproducible by the commands in §9):

- the adapter is **wired**: the routes call the handler and the handler calls the real dependencies;
- the **real Prisma reader** runs against real PostgreSQL rows with the real migrations applied;
- identity, organisation, workspace, division and role mappings behave as tabulated above;
- authorization fails closed (empty grants, unknown workspace, unverified email, inactive user);
- revocation stops discovery before any domain read;
- provenance survives the projection, including the unknown-is-not-zero rule;
- discovery mutates nothing (row counts before and after are compared).

**Not proven, and not claimed:**

| Item | State |
| --- | --- |
| G6 integration against a *live* Arkadia deployment | **NOT CLAIMED** — no platform credential was presented to a real deployment from this change |
| Farm OS → Arkadia governed **writes** | **NOT IMPLEMENTED** — by design; requires read-only acceptance first |
| Machine-to-machine credential | **NOT IMPLEMENTED** — platform-owner decision (CONTRACT-02 §4.2) |
| Explicit identity link table | **NOT IMPLEMENTED** — see §2 |
| Per-domain workflow acceptance with authorised identities (G7) | **OPEN** |
| Arkadia catalogue `adapter_state` for `rhema-farm-os` | still `NOT_IMPLEMENTED` on the platform side. Changing it is a platform claim that requires conformance evidence from a run against a real deployment, so this change does not touch it |

---

## 9. Verification commands and observed results

Run in the change's sandbox (node 24, npm 12, PostgreSQL 16 in a disposable container):

```
npm run typecheck                                # clean
npm run test:unit                                # 125 passed / 0 failed (74 new)
npm run test:atomic                              # 54 passed / 0 failed (10 new; needs PostgreSQL 16)
```

Live negative controls, each restored byte-identically afterwards (`sha256sum -c`):

| Control | Planted defect | Observed |
| --- | --- | --- |
| A | `prisma.auditEvent.create(...)` added to `readApprovals` | read-only guard reddens: `1 failed / 7 passed` |
| B | an empty `DivisionAccess` list widened to org-wide scope | two authorization controls redden: `2 failed / 50 passed` |
| C | the pre-repair provenance rule (unrecognised class falls through) | PostgreSQL control reddens: `1 failed / 9 passed` |

The unit suite is executed by `.github/workflows/ci.yml` (`Unit tests`). The PostgreSQL suite is
executed by `.github/workflows/validate.yml` (`npm run test:atomic`) against its `postgres:16`
service. No workflow file and no `package.json` script was modified: the new files sit in test
directories those gates already run.

---

## 10. Next steps

1. Run this adapter against a live Arkadia deployment with an authorised identity and record the
   exchange (closes G6 for the read half; needs deployment access, not code).
2. Promote the email binding to an explicit `IntegrationIdentityLink` (migration + admin surface).
3. Only after read-only acceptance: design the governed write mapping with `@idempotent` semantics,
   audit provenance, and an approval checkpoint — CONTRACT-02 reserves that decision.
4. Ask the platform owner to decide the machine-credential question before any unattended caller.
