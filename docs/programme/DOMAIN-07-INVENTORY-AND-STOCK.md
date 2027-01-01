# Farm OS domain 7 — inventory and stock

Directive §D.3 item 7. Measured at `3fccbad` (base of this branch).

## The gap this closes

Stock existed only as a side effect of two other domains: `StockMovement` keys off
`Ingredient` (feed ingredients) or `FinishedGood` (milled product), and assets are tracked for
custody rather than quantity. A farm could not record that it holds 400 gloves, 60 bags of
packaging or 20 litres of diesel, so the "inventory and stock" domain had no item register at
all and every consumable lived in an operator's head or a paper book.

`InventoryItem` and `InventoryMovement` are that register.

## What is recorded

| Field (`InventoryItem`) | Meaning |
| --- | --- |
| `divisionId` | the division that holds it; required, and the tenant boundary |
| `name` | what the farm calls it |
| `unit` | the denomination it is held in (`kg`, `litres`, `unit`); required |
| `sku` | optional, unique per division |
| `category` | optional free-text grouping |
| `reorderLevel` | optional minimum; absent means no policy exists |
| `notes` | free text |

| Field (`InventoryMovement`) | Meaning |
| --- | --- |
| `kind` | `RECEIPT`, `SURPLUS`, `ISSUE`, `ADJUSTMENT` — the sign lives here |
| `quantity` | a positive magnitude, stored to thousandths |
| `unit` | copied from the item at record time |
| `occurredAt` | when it happened; a future date is refused |
| `provenance` | `PRIMARY`, `RECONSTRUCTED`, `IMPORTED`, `DERIVED` |
| `verification` | `PENDING` on create; `VERIFIED` / `DISPUTED` only by human decision |
| `sourceRef` | the record a non-primary movement was rebuilt from |

## The invariants, and why each one exists

**Stock is a ledger, not a column.** `InventoryItem` has no `quantity` and no `balance`. The
balance is the sum of the item's movements, computed on read. A stored balance would have to be
maintained by every write path, and the first path that forgot would silently report stock the
farm does not have; a stored balance also cannot answer "what did we hold in November?" without
a second history table. A correction is therefore a new `ADJUSTMENT` row, never an overwrite.
The guard asserts the live column set so a later change cannot quietly add one back.

**The kind carries the sign.** `quantity` is always positive; `RECEIPT` and `SURPLUS` add,
`ISSUE` and `ADJUSTMENT` subtract. A signed column would let the same row be read as a negative
receipt in one report and a positive issue in another. `signedQuantity` throws on an
unrecognised kind rather than summing it as nothing.

**No movements is not a counted zero.** An item with an empty ledger reports `balance: 0` with
`balanceBasis: "NO_MOVEMENTS"`. The number is the same as a measured zero but the fact is not,
and the list summary reports `neverMovedCount` so an operator can see which items have never
been recorded rather than believing they were counted.

**No reorder policy is not a policy of zero.** `reorderLevel` is nullable and
`reorderStatus(null, …)` returns `belowReorder: null`, excluded from the below-reorder filter and
counted separately as `withoutPolicyCount`. Coercing it to `0` would put every unpoliced item
permanently "below reorder".

**A derived balance is not a confirmed balance.** `summariseStock` reports `balance` (everything
recorded) and `verifiedBalance` (only movements a human confirmed). A reconstructed opening
balance is visible and never counted as confirmed stock.

**Stock is exact or refused.** `DECIMAL(14,3)` stores thousandths. `assertExactQuantity` rejects
`0.0004` rather than rounding it to `0.000` (a movement of nothing recorded as a movement) or to
`0.001` (stock invented). `0` and negatives are rejected: a movement of nothing is not a
movement.

**A unit that differs cannot join a balance.** Three kilograms plus two litres is not five of
anything. The unit is server-owned — a client cannot post one — so a movement always carries the
item's unit, and `assertUnitMatches` refuses any mismatch rather than assuming a conversion rate
the system has no basis to know.

**A reconstruction must name its source.** `RECONSTRUCTED`, `IMPORTED` and `DERIVED` movements
require `sourceRef`; without it they are indistinguishable from an observation once they are in
the ledger.

**A reconstruction never becomes confirmed stock.** `verification` starts `PENDING` and only a
human decision moves it. `decideMovement` writes `inventory.movement.verify` /
`inventory.movement.dispute` as literals so the audit inventory can see them.

**Stock movement is append-only and audited in the same transaction.** `withAudit` wraps the
insert; an audit failure rolls the movement back with it, so no movement exists without its
`inventory.movement.record` evidence.

## Authorization and tenancy

`ops:write` is required for a movement or an item, `ops:read` for a read. Division access is
checked with `assertDivisionAccess`, and — because that helper short-circuits for an org-wide
role — every read is *also* scoped to the actor's own organisation. A row belonging to another
organisation is concealed as `404`, not refused with `403`: an outsider must not learn that the
item exists. A movement is addressable only through the item that owns it; the pair is checked
and a mismatch is `404`.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/inventory` | items with derived stock, filters `divisionId`, `category`, `search`, `belowReorder` |
| `POST` | `/api/inventory` | create an item |
| `GET` | `/api/inventory/{id}` | one item with stock summary and reorder status |
| `GET` | `/api/inventory/{id}/movements` | the ledger for an item |
| `POST` | `/api/inventory/{id}/movements` | record a movement |
| `POST` | `/api/inventory/{id}/movements/{movementId}/decision` | confirm or dispute a movement |

## What this does not claim

- **No Arkadia One write.** Product-to-platform integration stays read-only until read-only
  acceptance is signed off; no adapter was extended here.
- **No procurement link.** A `RECEIPT` does not name a purchase order, supplier invoice or cost;
  domain 8 and domain 10 own those, and joining them is a follow-on rather than a hole this
  slice fills.
- **No unit conversion, no lot/expiry tracking, no bin or warehouse location, no barcode.**
  These are recorded follow-ons.
- **No surface yet.** The domain is reachable through the API and is exercised by the acceptance
  and atomicity suites; an operations page is a separate slice, matching domain 11.
- **Not merged, not deployed, not accepted.**
