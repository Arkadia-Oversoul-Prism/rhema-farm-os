import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { Detail } from "@/components/Detail";
import { Notice } from "@/components/Notice";
import { Badge, EmptyState, Section } from "@/components/ui";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import { listAnimals } from "@/lib/services/animals";
import { listCycles } from "@/lib/services/aquaculture";
import { listFinishedGoods } from "@/lib/services/feed";
import { listCustomers, listOrders, listProducts } from "@/lib/services/sales";
import { addCustomerAction, addOrderAction, addProductAction } from "@/app/actions";
import { label, money, shortDate } from "@/lib/format";
import { ORDER_STAGES, statusTone } from "@/lib/status";

export const dynamic = "force-dynamic";

export default async function SalesPage({
  searchParams
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const actor = await requirePageActor("sales:read");
  const { ok, error } = await searchParams;
  const canWrite = hasCapability(actor, "sales:write");

  const [divisions, customers, products, orders, animals, cycles, finishedGoods] = await Promise.all([
    listDivisions(actor),
    listCustomers(actor),
    listProducts(actor),
    listOrders(actor, { limit: 60 }),
    listAnimals(actor, { limit: 200 }),
    listCycles(actor),
    listFinishedGoods(actor)
  ]);

  const sellableAnimals = animals.filter((animal) => animal.status === "AVAILABLE" || animal.status === "RESERVED");
  const cohorts = cycles.flatMap((cycle) =>
    cycle.cohorts
      .filter((cohort) => cohort.currentQuantity > 0)
      .map((cohort) => ({ ...cohort, cycleName: cycle.name, unitName: cycle.unit.name }))
  );

  const openOrders = orders.filter((order) => !["FULFILLED", "CANCELLED"].includes(order.status));
  const outstanding = orders.reduce((total, order) => total + Number(order.totalAmount) - Number(order.amountPaid), 0);

  return (
    <AppShell
      actor={actor}
      eyebrow="Commercial"
      title="Sales and farm shop"
      subtitle="Enquiry → reservation → confirmed → paid → fulfilled. Every balance stays traceable."
      crumbs={[{ label: "Sales" }]}
      actions={
        canWrite ? (
          <a className="btn small" href="#new-order">
            New order
          </a>
        ) : undefined
      }
    >
      <Notice ok={ok} error={error} />

      <div className="kpi-strip">
        <div className="kpi">
          <span className="label">Orders on view</span>
          <span className="value">{openOrders.length}</span>
          <span className="hint">{orders.length} order record(s) matching this view</span>
        </div>
        <div className="kpi">
          <span className="label">Outstanding on these orders</span>
          <span className="value" style={{ fontSize: 21 }}>{money(outstanding)}</span>
          <span className="hint">Recorded total minus recorded payments</span>
        </div>
        <div className="kpi">
          <span className="label">Customers</span>
          <span className="value">{customers.length}</span>
          <span className="hint">Customer register</span>
        </div>
        <div className="kpi">
          <span className="label">Products</span>
          <span className="value">{products.length}</span>
          <span className="hint">{finishedGoods.length} finished stock item(s)</span>
        </div>
      </div>

      <div className="card">
        <div className="muted-sm mb-1">Order stages</div>
        <div className="segmented">
          {ORDER_STAGES.map((stage) => (
            <span key={stage} className="chip">
              {stage}
            </span>
          ))}
          <span className="chip" style={{ borderColor: "var(--danger)", color: "var(--danger)" }}>
            Cancelled
          </span>
        </div>
      </div>

      <Section title="Orders" hint="Open an order for payments, delivery and fulfilment.">
        <div className="card">
          {orders.length === 0 ? (
            <EmptyState title="No order recorded">Create the first enquiry, reservation or confirmed order.</EmptyState>
          ) : (
            <ul className="record-list">
              {orders.map((order) => {
                const balance = Number(order.totalAmount) - Number(order.amountPaid);
                return (
                  <li key={order.id}>
                    <Link className="record" href={`/sales/orders/${order.id}`}>
                      <div className="record-top">
                        <div>
                          <div className="record-title">{order.orderNumber}</div>
                          <div className="record-sub">
                            {order.customer.name} · {order.division.name} · {shortDate(order.placedAt)}
                          </div>
                        </div>
                        <Badge tone={statusTone(order.status)}>{label(order.status)}</Badge>
                      </div>
                      <div className="record-meta">
                        <span>Total {money(order.totalAmount.toString())}</span>
                        <span>Paid {money(order.amountPaid.toString())}</span>
                        {balance > 0.004 ? <span className="badge warn">{money(balance)} due</span> : <span className="badge ok">settled</span>}
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Section>

      {canWrite ? (
        <Section title="New order" id="new-order" hint="The order records the sale. Prices are not overwritten by the catalogue.">
          <div className="card">
            <form action={addOrderAction}>
              <label htmlFor="orderCustomer">Customer</label>
              <select id="orderCustomer" name="customerId" required>
                {customers.map((customer) => (
                  <option key={customer.id} value={customer.id}>
                    {customer.name}
                  </option>
                ))}
              </select>
              <div className="form-grid two">
                <div>
                  <label htmlFor="orderDivision">Division</label>
                  <select id="orderDivision" name="divisionId" required defaultValue={divisions[0]?.id}>
                    {divisions.map((division) => (
                      <option key={division.id} value={division.id}>
                        {division.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="orderStatus">Stage</label>
                  <select id="orderStatus" name="status" defaultValue="ENQUIRY">
                    <option value="ENQUIRY">Enquiry</option>
                    <option value="RESERVATION">Reservation</option>
                    <option value="CONFIRMED">Confirmed order</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="orderProduct">Product (optional)</label>
                  <select id="orderProduct" name="productId" defaultValue="">
                    <option value="">—</option>
                    {products.map((product) => (
                      <option key={product.id} value={product.id}>
                        {product.name} — {money(product.price.toString())}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="orderAnimal">Animal (optional)</label>
                  <select id="orderAnimal" name="animalId" defaultValue="">
                    <option value="">—</option>
                    {sellableAnimals.map((animal) => (
                      <option key={animal.id} value={animal.id}>
                        {animal.tag} {animal.name ? `— ${animal.name}` : ""} ({label(animal.species)})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="orderCohort">Fish cohort (optional)</label>
                  <select id="orderCohort" name="cohortId" defaultValue="">
                    <option value="">—</option>
                    {cohorts.map((cohort) => (
                      <option key={cohort.id} value={cohort.id}>
                        {cohort.unitName} — {cohort.label} ({cohort.currentQuantity} left)
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="orderQuantity">Quantity</label>
                  <input id="orderQuantity" name="quantity" type="number" min={0.001} step="0.001" defaultValue={1} inputMode="decimal" />
                </div>
                <div>
                  <label htmlFor="orderPrice">Unit price (₦)</label>
                  <input id="orderPrice" name="unitPrice" type="number" min={0} step="0.01" inputMode="decimal" />
                </div>
              </div>
              <label htmlFor="orderNotes">Notes</label>
              <input id="orderNotes" name="notes" maxLength={1000} />
              <button className="btn wide" type="submit" style={{ marginTop: 12 }}>
                Create order
              </button>
            </form>
          </div>
        </Section>
      ) : null}

      <div className="grid two">
        <Section title="Customers">
          <div className="card">
            {customers.length === 0 ? <p className="empty">No customer yet.</p> : null}
            <ul className="list tight">
              {customers.map((customer) => (
                <li key={customer.id}>
                  <div>
                    <span className="title">{customer.name}</span>
                    <div className="muted">{customer.phone ?? customer.email ?? "No contact recorded"}</div>
                  </div>
                  <Badge tone="outline">{customer._count.orders} order(s)</Badge>
                </li>
              ))}
            </ul>
            {canWrite ? (
              <Detail id="add-customer" summary="Add a customer">
                <form action={addCustomerAction}>
                  <div className="form-grid two">
                    <div>
                      <label htmlFor="customerName">Name</label>
                      <input id="customerName" name="name" required maxLength={120} />
                    </div>
                    <div>
                      <label htmlFor="customerPhone">Phone</label>
                      <input id="customerPhone" name="phone" maxLength={40} inputMode="tel" />
                    </div>
                    <div>
                      <label htmlFor="customerEmail">Email</label>
                      <input id="customerEmail" name="email" type="email" maxLength={160} />
                    </div>
                    <div>
                      <label htmlFor="customerAddress">Address</label>
                      <input id="customerAddress" name="address" maxLength={300} />
                    </div>
                  </div>
                  <button className="btn" type="submit" style={{ marginTop: 12 }}>
                    Save customer
                  </button>
                </form>
              </Detail>
            ) : null}
          </div>
        </Section>

        <Section title="Products and prices">
          <div className="card">
            {products.length === 0 ? <p className="empty">No product recorded.</p> : null}
            <ul className="list tight">
              {products.map((product) => (
                <li key={product.id}>
                  <div>
                    <span className="title">{product.name}</span>
                    <div className="muted">
                      {label(product.category)} · {product.unit}
                    </div>
                  </div>
                  <span className="numeric">{money(product.price.toString())}</span>
                </li>
              ))}
            </ul>
            {canWrite ? (
              <Detail id="add-product" summary="Add a product">
                <form action={addProductAction}>
                  <div className="form-grid two">
                    <div>
                      <label htmlFor="productName">Name</label>
                      <input id="productName" name="name" required maxLength={120} />
                    </div>
                    <div>
                      <label htmlFor="productCategory">Category</label>
                      <select id="productCategory" name="category" defaultValue="OTHER">
                        <option value="LIVE_ANIMAL">Live animal</option>
                        <option value="FEED">Feed</option>
                        <option value="PRODUCE">Produce</option>
                        <option value="SERVICE">Service</option>
                        <option value="OTHER">Other</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="productPrice">Price (₦)</label>
                      <input id="productPrice" name="price" type="number" min={0.01} step="0.01" required inputMode="decimal" />
                    </div>
                    <div>
                      <label htmlFor="productUnit">Unit</label>
                      <input id="productUnit" name="unit" defaultValue="unit" maxLength={20} />
                    </div>
                    <div>
                      <label htmlFor="productDivision">Division (optional)</label>
                      <select id="productDivision" name="divisionId" defaultValue="">
                        <option value="">Organisation-wide</option>
                        {divisions.map((division) => (
                          <option key={division.id} value={division.id}>
                            {division.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label htmlFor="productFinishedGood">Finished stock (for feed)</label>
                      <select id="productFinishedGood" name="finishedGoodId" defaultValue="">
                        <option value="">Not stock-tracked</option>
                        {finishedGoods.map((good) => (
                          <option key={good.id} value={good.id}>
                            {good.name} ({good.balance.toFixed(1)} {good.unit})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div className="check-row">
                    <label>
                      <input type="checkbox" name="trackStock" /> Track finished stock for this product
                    </label>
                  </div>
                  <button className="btn" type="submit" style={{ marginTop: 12 }}>
                    Save product
                  </button>
                </form>
              </Detail>
            ) : null}
          </div>
        </Section>
      </div>
    </AppShell>
  );
}
