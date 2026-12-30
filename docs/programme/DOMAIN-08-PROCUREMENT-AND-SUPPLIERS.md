# Farm OS domain 8 — procurement and suppliers

Directive §D.3 item 8. Measured at `84fa66c` (base of this branch, the head of the inventory
stack `#14 → #15 → #16`).

## The gap this closes

A supplier existed as a name attached to a feed ingredient, and stock could only be increased by
recording a movement by hand. Nothing recorded what the farm had *agreed to buy*, who authorised
it, or which delivery produced which stock. Domain 7's own record names the hole:

> **No procurement link.** A `RECEIPT` names no purchase order, no invoice and no cost.

A farm could therefore hold 400 litres of diesel with no answer to "ordered by whom, approved by
whom, against which order, at what price". `SupplierEngagement`, `PurchaseOrder` and
`PurchaseOrderLine` are that answer, and a receipt now writes an `InventoryMovement` that names
the line it arrived against.

## Why the tenant boundary is the engagement, not the supplier

`Supplier` predates the organisational model: it carries no `orgId`, the feed mill shares it, and
its rows are referenced by `Ingredient` and `Transaction`. Adding a tenant column would have meant
choosing an owner for rows whose owner is unknown — a silent migration of other domains' data.

What is genuinely division-scoped is the *relationship*: the account reference, the payment terms,
and whether the farm may still buy from this party. `SupplierEngagement` holds exactly that, is
unique per `(divisionId, supplierId)`, and is the only thing a purchase order may hang from.
`Supplier` is untouched, so no existing feed behaviour changed.

## What is recorded

| Field (`SupplierEngagement`) | Meaning |
| --- | --- |
| `divisionId` | the division that trades with the supplier; the tenant boundary |
| `supplierId` | the party; a party may be engaged by several divisions |
| `accountRef` | the farm's account number with them, optional |
| `paymentTermsDays` | agreed terms, optional — absent is unknown, not zero |
| `isActive` | false after a suspension; history is kept |
| `suspendedAt` / `suspendedReason` | when and why buying stopped |

| Field (`PurchaseOrder`) | Meaning |
| --- | --- |
| `divisionId`, `engagementId` | who is buying and from which relationship |
| `reference` | the farm's own order number, unique per division |
| `status` | `PLANNED → PENDING → APPROVED / REJECTED`, `→ ABORTED`, `→ COMPLETED` |
| `currency` | server-owned from the organisation; a client cannot supply one |
| `requestedById` / `submittedAt` | who raised it and when it went for approval |
| `decidedById` / `decidedAt` / `decisionReason` | who decided, when, and why |

| Field (`PurchaseOrderLine`) | Meaning |
| --- | --- |
| `inventoryItemId` | optional: the stock item a receipt will land in |
| `description`, `unit` | what is being bought, in which denomination |
| `quantity` | ordered quantity, stored to thousandths |
| `unitPrice` | agreed price, stored to the cent |

## The invariants, and why each one exists

**An order is a commitment, not a cost.** No amount is booked here. `unitPrice` is what was
agreed; the money that actually moved belongs to domain 10 (finance), and a purchase order that
posted a transaction would make the order the source of a figure it cannot support.

**A total of nothing is not a total of zero.** An order with no lines reports
`orderedValue: null`. Reporting `0` would be indistinguishable from an order whose goods are free,
and "unknown is not zero" is the same rule the facilities area and the harvest records follow.

**What has arrived is derived from the ledger, not stored.** `PurchaseOrder` has no
`receivedQuantity`. It is the sum of the inventory movements that name each line, computed on
read. A stored figure would have to be maintained by every receipt path, and the first path that
forgot it would report an order as outstanding after the goods were on the shelf. It also lets a
line's history survive a re-denomination of the item, because the movement carries the unit that
was ordered.

**Status is not overloaded with partiality.** A partly delivered order is still `APPROVED` and
reports `partiallyReceived` from the ledger. `COMPLETED` means "every line has fully arrived", so
the status keeps meaning "authorised to buy" rather than becoming a progress bar.

**The requester is not the approver.** `assertSeparateDecider` refuses a decision by the person
who raised the order — the same separation the harvest decision and the post-production sign-off
enforce. One actor must not both propose a commitment and authorise it.

**A rejection must say why; an approval need not.** `REJECT` without a reason is refused, because
the requester's next action depends on it.

**A receipt is a ledger row, and only an approved order can produce one.** Receiving writes
`InventoryMovement(kind=RECEIPT, provenance=PRIMARY, sourceRef=<order reference>,
purchaseOrderLineId=<line>)` in the same transaction as the audit event. It still needs a human to
confirm it through domain 7's decision step: arrival is not verification.

**Over-receipt is refused, not clamped.** A delivery larger than the order is a discrepancy
somebody must resolve. Clamping it to the outstanding quantity would erase the discrepancy and
quietly disagree with the delivery note.

**An order that has received stock cannot be abandoned.** `ABORTED` is a status, never a delete,
and it is refused once anything has arrived — an abandoned order with stock against it is a
contradiction.

**A unit that cannot join the ledger is refused at both ends.** A line ordered in a unit the item
is not held in is rejected at creation, and a receipt into an item that has since been
re-denominated is rejected at the door, using domain 7's own `assertUnitMatches`. No conversion is
assumed.

**Tenancy is division *and* organisation.** `assertDivisionAccess` short-circuits for an org-wide
role, so an administrator of another organisation would pass it. Every read and write is therefore
also scoped to the actor's own organisation, and a row outside it is concealed as `404` rather
than refused.

**Suspension stops buying, not history.** A suspended engagement refuses new orders and refuses
submission of a planned one; the orders already raised stay readable, and restoring the engagement
is the same decision in the other direction.

## Evidence

| Measurement | Command | Result |
| --- | --- | --- |
| Schema | `npx prisma validate` | valid |
| Types | `npm run typecheck` | exit 0 |
| Unit | `npm run test:unit` | **181 passed** (165 at base + 16) |
| Acceptance | `npm run test:acceptance` | **24 passed** (domain 8 `PARTIAL → PRESENT`) |
| Atomicity | `npm run test:atomic` | **103 passed** (83 at base + 20) |
| Build | `npm run build` | exit 0, migrations applied to PostgreSQL 17 |

Five negative controls, each planted at the definition so every call site inherits it, each
restored from a saved pristine copy with `sha256sum -c` verified: separation of duties (2 nodes),
over-receipt (2), completion on full receipt (2), unknown-not-zero total (1), organisation tenancy
(2). Full detail in `docs/programme/evidence/pulse-57/`.

## What this does not claim

- **No supplier invoice and no payment.** A purchase order is not an invoice; matching an invoice
  to an order and paying it is domain 10's work.
- **No approval limits or thresholds.** Any operations role with write access to the division can
  approve, subject to the separation rule. A value-based authority matrix is a policy decision
  this slice does not invent.
- **No goods-received note document, no partial-delivery scheduling, no returns.**
- **No UI surface.** API and suites only, matching the shape of domains 7 and 11.
- **No Arkadia One write.** Product-to-platform integration stays read-only until read-only
  acceptance is signed off; no adapter was extended here.
- **Not merged, not deployed, not accepted.** Merge order is `#14 → #15 → #16 → this branch`, and
  every one of those merges is a human act.
