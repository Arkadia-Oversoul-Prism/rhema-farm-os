import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { Notice } from "@/components/Notice";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { getOrder } from "@/lib/services/sales";
import { addDeliveryAction, addPaymentAction, cancelOrderAction, fulfilOrderAction } from "@/app/actions";
import { label, money, shortDate, today } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function OrderPage({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const { id } = await params;
  const { ok, error } = await searchParams;
  const actor = await requirePageActor("sales:read");
  const order = await getOrder(actor, id);
  const canWrite = hasCapability(actor, "sales:write");
  const outstanding = Number(order.totalAmount) - Number(order.amountPaid);

  return (
    <AppShell actor={actor} title={order.orderNumber} subtitle={`${order.customer.name} · ${order.division.name}`}>
      <Notice ok={ok} error={error} />

      <div className="grid three">
        <div className="stat">
          <b>{money(order.totalAmount.toString())}</b>
          <span>Order total</span>
        </div>
        <div className="stat">
          <b>{money(order.amountPaid.toString())}</b>
          <span>Paid</span>
        </div>
        <div className="stat">
          <b>{money(outstanding)}</b>
          <span>Outstanding</span>
        </div>
      </div>

      <p>
        Status: <span className="badge warn">{label(order.status)}</span> · Placed {shortDate(order.placedAt)}
      </p>
      {order.notes ? <p className="muted">{order.notes}</p> : null}

      <h2>Items</h2>
      <div className="card scroll">
        <table className="table">
          <thead>
            <tr>
              <th>Item</th>
              <th>Qty</th>
              <th>Unit price</th>
              <th>Line total</th>
            </tr>
          </thead>
          <tbody>
            {order.items.map((item) => (
              <tr key={item.id}>
                <td>
                  {item.description}
                  {item.animal ? <div className="muted">Animal: {item.animal.status}</div> : null}
                </td>
                <td>{item.quantity.toString()}</td>
                <td>{money(item.unitPrice.toString())}</td>
                <td>{money(item.lineTotal.toString())}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Payments</h2>
      <div className="card">
        {order.payments.length === 0 ? <p className="empty">No payment recorded.</p> : null}
        <ul className="list">
          {order.payments.map((payment) => (
            <li key={payment.id}>
              <div>
                <strong>{money(payment.amount.toString())}</strong>
                <div className="muted">
                  {label(payment.method)} · {shortDate(payment.paidAt)}
                  {payment.reference ? ` · ${payment.reference}` : ""}
                </div>
              </div>
            </li>
          ))}
        </ul>

        {canWrite && order.status !== "CANCELLED" && outstanding > 0 ? (
          <details open>
            <summary>Record a payment</summary>
            <form action={addPaymentAction}>
              <input type="hidden" name="orderId" value={order.id} />
              <div className="form-grid two">
                <div>
                  <label htmlFor="paymentAmount">Amount (₦)</label>
                  <input id="paymentAmount" name="amount" type="number" min={0.01} step="0.01" defaultValue={outstanding.toFixed(2)} required />
                </div>
                <div>
                  <label htmlFor="paymentMethod">Method</label>
                  <select id="paymentMethod" name="method" defaultValue="CASH">
                    <option value="CASH">Cash</option>
                    <option value="TRANSFER">Transfer</option>
                    <option value="POS">POS</option>
                    <option value="CHEQUE">Cheque</option>
                    <option value="OTHER">Other</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="paymentDate">Date</label>
                  <input id="paymentDate" name="paidAt" type="date" defaultValue={today()} />
                </div>
                <div>
                  <label htmlFor="paymentReference">Reference</label>
                  <input id="paymentReference" name="reference" maxLength={80} />
                </div>
              </div>
              <button className="btn" type="submit" style={{ marginTop: 12 }}>
                Save payment
              </button>
            </form>
          </details>
        ) : null}
      </div>

      <h2>Delivery</h2>
      <div className="card">
        {order.deliveries.length === 0 ? <p className="empty">No delivery recorded.</p> : null}
        <ul className="list">
          {order.deliveries.map((delivery) => (
            <li key={delivery.id}>
              <div>
                <strong>{label(delivery.status)}</strong>
                <div className="muted">
                  {delivery.deliveredAt ? shortDate(delivery.deliveredAt) : "Not delivered"}
                  {delivery.recipient ? ` · ${delivery.recipient}` : ""}
                </div>
              </div>
            </li>
          ))}
        </ul>

        {canWrite && order.status !== "FULFILLED" && order.status !== "CANCELLED" ? (
          <details>
            <summary>Record a delivery</summary>
            <form action={addDeliveryAction}>
              <input type="hidden" name="orderId" value={order.id} />
              <div className="form-grid two">
                <div>
                  <label htmlFor="deliveryStatus">Status</label>
                  <select id="deliveryStatus" name="status" defaultValue="DELIVERED">
                    <option value="PENDING">Pending</option>
                    <option value="IN_TRANSIT">In transit</option>
                    <option value="DELIVERED">Delivered</option>
                    <option value="FAILED">Failed</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="deliveryRecipient">Received by</label>
                  <input id="deliveryRecipient" name="recipient" maxLength={120} />
                </div>
              </div>
              <p className="muted">Marking a delivery as delivered also fulfils the order and updates stock.</p>
              <button className="btn" type="submit" style={{ marginTop: 8 }}>
                Save delivery
              </button>
            </form>
          </details>
        ) : null}
      </div>

      {canWrite && order.status !== "FULFILLED" && order.status !== "CANCELLED" ? (
        <div className="card">
          <h3>Finish the order</h3>
          <p className="muted">
            Fulfilment marks animals sold, reduces fish cohorts and finished feed stock, and keeps the sale traceable.
          </p>
          <div className="row">
            <form action={fulfilOrderAction}>
              <input type="hidden" name="orderId" value={order.id} />
              <button className="btn" type="submit">
                Fulfil order
              </button>
            </form>
            <form action={cancelOrderAction}>
              <input type="hidden" name="orderId" value={order.id} />
              <button className="btn danger" type="submit">
                Cancel order
              </button>
            </form>
          </div>
        </div>
      ) : null}

      <p>
        <Link className="btn secondary" href="/sales">
          Back to sales
        </Link>
      </p>
    </AppShell>
  );
}
