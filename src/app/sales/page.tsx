import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { Notice } from "@/components/Notice";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import { listAnimals } from "@/lib/services/animals";
import { listCycles } from "@/lib/services/aquaculture";
import { listFinishedGoods } from "@/lib/services/feed";
import { listCustomers, listOrders, listProducts } from "@/lib/services/sales";
import { addCustomerAction, addOrderAction, addProductAction } from "@/app/actions";
import { label, money, shortDate } from "@/lib/format";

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
    listOrders(actor, { limit: 50 }),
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

  return (
    <AppShell actor={actor} title="Sales" subtitle="Customers, prices, orders, payments and delivery.">
      <Notice ok={ok} error={error} />

      <div className="grid three">
        <div className="stat">
          <b>{orders.filter((order) => !["FULFILLED", "CANCELLED"].includes(order.status)).length}</b>
          <span>Open orders</span>
        </div>
        <div className="stat">
          <b>{money(orders.reduce((total, order) => total + Number(order.totalAmount) - Number(order.amountPaid), 0))}</b>
          <span>Outstanding on these orders</span>
        </div>
        <div className="stat">
          <b>{customers.length}</b>
          <span>Customers</span>
        </div>
      </div>

      <h2>Orders</h2>
      <div className="card">
        {orders.length === 0 ? <p className="empty">No orders recorded.</p> : null}
        <ul className="list">
          {orders.map((order) => (
            <li key={order.id}>
              <div>
                <Link href={`/sales/orders/${order.id}`}>
                  <strong>{order.orderNumber}</strong>
                </Link>
                <div className="muted">
                  {order.customer.name} · {order.division.name} · {shortDate(order.placedAt)}
                </div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div>{money(order.totalAmount.toString())}</div>
                <span
                  className={
                    order.status === "FULFILLED"
                      ? "badge ok"
                      : order.status === "CANCELLED"
                        ? "badge red"
                        : "badge warn"
                  }
                >
                  {label(order.status)}
                </span>
              </div>
            </li>
          ))}
        </ul>
      </div>

      {canWrite ? (
        <>
          <h2>New order</h2>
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
                  <input id="orderQuantity" name="quantity" type="number" min={0.001} step="0.001" defaultValue={1} />
                </div>
                <div>
                  <label htmlFor="orderPrice">Unit price (₦)</label>
                  <input id="orderPrice" name="unitPrice" type="number" min={0} step="0.01" />
                </div>
              </div>
              <label htmlFor="orderNotes">Notes</label>
              <input id="orderNotes" name="notes" maxLength={1000} />
              <button className="btn" type="submit" style={{ marginTop: 12 }}>
                Create order
              </button>
            </form>
          </div>

          <h2>Customers</h2>
          <div className="card">
            <details>
              <summary>Add a customer</summary>
              <form action={addCustomerAction}>
                <div className="form-grid two">
                  <div>
                    <label htmlFor="customerName">Name</label>
                    <input id="customerName" name="name" required maxLength={120} />
                  </div>
                  <div>
                    <label htmlFor="customerPhone">Phone</label>
                    <input id="customerPhone" name="phone" maxLength={40} />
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
            </details>
          </div>

          <h2>Products and prices</h2>
          <div className="card scroll">
            {products.length === 0 ? <p className="empty">No products recorded.</p> : null}
            {products.length > 0 ? (
              <table className="table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Category</th>
                    <th>Price</th>
                    <th>Unit</th>
                  </tr>
                </thead>
                <tbody>
                  {products.map((product) => (
                    <tr key={product.id}>
                      <td>{product.name}</td>
                      <td>{label(product.category)}</td>
                      <td>{money(product.price.toString())}</td>
                      <td>{product.unit}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}

            <details>
              <summary>Add a product</summary>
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
                    <input id="productPrice" name="price" type="number" min={0.01} step="0.01" required />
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
                <label style={{ marginTop: 10 }}>
                  <input type="checkbox" name="trackStock" style={{ width: "auto", marginRight: 6 }} /> Track finished stock for this product
                </label>
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save product
                </button>
              </form>
            </details>
          </div>
        </>
      ) : null}

      <h2>Customers on record</h2>
      <div className="card">
        {customers.length === 0 ? <p className="empty">No customers yet.</p> : null}
        <ul className="list">
          {customers.map((customer) => (
            <li key={customer.id}>
              <div>
                <strong>{customer.name}</strong>
                <div className="muted">{customer.phone ?? customer.email ?? "No contact recorded"}</div>
              </div>
              <span className="badge">{customer._count.orders} order(s)</span>
            </li>
          ))}
        </ul>
      </div>
    </AppShell>
  );
}
