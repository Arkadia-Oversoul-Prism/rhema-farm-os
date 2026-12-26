import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { Detail } from "@/components/Detail";
import { Notice } from "@/components/Notice";
import { Badge, Section } from "@/components/ui";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { getOrder } from "@/lib/services/sales";
import { addDeliveryAction, addPaymentAction, cancelOrderAction, fulfilOrderAction } from "@/app/actions";
import { label, money, shortDate, today } from "@/lib/format";
import { ORDER_STAGES, orderStageIndex, statusTone } from "@/lib/status";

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
  const stage = orderStageIndex(order.status);
  const cancelled = order.status === "CANCELLED";

  const history = [
    { at: order.placedAt, title: "Order placed", detail: `${label(order.status)} · ${order.division.name}` },
    ...order.payments.map((payment) => ({
      at: payment.paidAt,
      title: `Payment ${money(payment.amount.toString())}`,
      detail: `${label(payment.method)}${payment.reference ? ` · ${payment.reference}` : ""}`
    })),
    ...order.deliveries.map((delivery) => ({
      at: delivery.deliveredAt ?? delivery.createdAt,
      title: `Delivery ${label(delivery.status)}`,
      detail: delivery.recipient ? `Received by ${delivery.recipient}` : "Recipient not recorded"
    }))
  ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));

  return (
    <AppShell
      actor={actor}
      eyebrow="Sales · Order"
      title={order.orderNumber}
      subtitle={`${order.customer.name} · ${order.division.name}`}
      crumbs={[{ href: "/sales", label: "Sales" }, { label: order.orderNumber }]}
      actions={<Badge tone={statusTone(order.status)}>{label(order.status)}</Badge>}
    >
      <Notice ok={ok} error={error} />

      <div className="card">
        <div className="between mb-1">
          <span className="muted-sm">Order progress</span>
          <span className="muted-sm">Placed {shortDate(order.placedAt)}</span>
        </div>
        {cancelled ? (
          <div className="alert error" style={{ margin: 0 }}>
            This order was cancelled. Stock and financial records are preserved; nothing was deleted.
          </div>
        ) : (
          <ol className="stage-track">
            {ORDER_STAGES.map((name, index) => (
              <li key={name} className={index < stage ? "done" : index === stage ? "current" : ""}>
                <span className="dot" />
                <span>{name}</span>
              </li>
            ))}
          </ol>
        )}
      </div>

      <div className="kpi-strip">
        <div className="kpi">
          <span className="label">Order total</span>
          <span className="value" style={{ fontSize: 21 }}>{money(order.totalAmount.toString())}</span>
          <span className="hint">Recorded on the order</span>
        </div>
        <div className="kpi">
          <span className="label">Paid</span>
          <span className="value" style={{ fontSize: 21 }}>{money(order.amountPaid.toString())}</span>
          <span className="hint">{order.payments.length} payment(s)</span>
        </div>
        <div className="kpi">
          <span className="label">Outstanding</span>
          <span className="value" style={{ fontSize: 21 }}>{money(Math.max(outstanding, 0))}</span>
          <span className="hint">Never inferred; payments are recorded</span>
        </div>
        <div className="kpi">
          <span className="label">Delivery</span>
          <span className="value" style={{ fontSize: 18 }}>
            {order.deliveries[0] ? label(order.deliveries[0].status) : "Not recorded"}
          </span>
          <span className="hint">{order.deliveries.length} delivery record(s)</span>
        </div>
      </div>

      {order.notes ? <p className="muted">{order.notes}</p> : null}

      <Section title="Items">
        <div className="card scroll">
          <table className="table responsive">
            <thead>
              <tr>
                <th>Item</th>
                <th className="num">Qty</th>
                <th className="num">Unit price</th>
                <th className="num">Line total</th>
              </tr>
            </thead>
            <tbody>
              {order.items.map((item) => (
                <tr key={item.id}>
                  <td data-label="Item">
                    {item.description}
                    {item.animal ? <div className="muted">Animal status: {label(item.animal.status)}</div> : null}
                    {item.cohort ? <div className="muted">Cohort: {item.cohort.label}</div> : null}
                  </td>
                  <td data-label="Qty" className="num">
                    {Number(item.quantity)}
                  </td>
                  <td data-label="Unit price" className="num">
                    {money(item.unitPrice.toString())}
                  </td>
                  <td data-label="Line total" className="num">
                    {money(item.lineTotal.toString())}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <div className="grid two">
        <Section title="Payments">
          <div className="card">
            {order.payments.length === 0 ? <p className="empty">No payment recorded.</p> : null}
            <ul className="list tight">
              {order.payments.map((payment) => (
                <li key={payment.id}>
                  <div>
                    <span className="title">{money(payment.amount.toString())}</span>
                    <div className="muted">
                      {label(payment.method)} · {shortDate(payment.paidAt)}
                      {payment.reference ? ` · ${payment.reference}` : ""}
                    </div>
                  </div>
                </li>
              ))}
            </ul>

            {canWrite && !cancelled && outstanding > 0 ? (
              <Detail id="record-payment" summary="Record a payment" defaultOpen>
                <form action={addPaymentAction}>
                  <input type="hidden" name="orderId" value={order.id} />
                  <div className="form-grid two">
                    <div>
                      <label htmlFor="paymentAmount">Amount (₦)</label>
                      <input
                        id="paymentAmount"
                        name="amount"
                        type="number"
                        min={0.01}
                        step="0.01"
                        defaultValue={outstanding.toFixed(2)}
                        required
                        inputMode="decimal"
                      />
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
                  <p className="muted">A payment cannot exceed the order total. It writes a linked income transaction.</p>
                  <button className="btn wide" type="submit">
                    Save payment
                  </button>
                </form>
              </Detail>
            ) : null}
          </div>
        </Section>

        <Section title="Delivery">
          <div className="card">
            {order.deliveries.length === 0 ? <p className="empty">No delivery recorded.</p> : null}
            <ul className="list tight">
              {order.deliveries.map((delivery) => (
                <li key={delivery.id}>
                  <div>
                    <span className="title">{label(delivery.status)}</span>
                    <div className="muted">
                      {delivery.deliveredAt ? shortDate(delivery.deliveredAt) : "Not delivered"}
                      {delivery.recipient ? ` · ${delivery.recipient}` : ""}
                    </div>
                  </div>
                </li>
              ))}
            </ul>

            {canWrite && !["FULFILLED", "CANCELLED"].includes(order.status) ? (
              <Detail id="record-delivery" summary="Record a delivery">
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
                  <p className="muted">Marking a delivery as delivered also fulfils the order and updates stock once.</p>
                  <button className="btn small" type="submit" style={{ marginTop: 8 }}>
                    Save delivery
                  </button>
                </form>
              </Detail>
            ) : null}
          </div>
        </Section>
      </div>

      <Section title="Order history">
        <div className="card">
          <ul className="timeline">
            {history.map((entry, index) => (
              <li key={`${entry.title}-${index}`}>
                <div className="t-title">{entry.title}</div>
                <div className="t-meta">
                  {entry.at.toISOString().slice(0, 16).replace("T", " ")} · {entry.detail}
                </div>
              </li>
            ))}
          </ul>
        </div>
      </Section>

      {canWrite && !["FULFILLED", "CANCELLED"].includes(order.status) ? (
        <Section title="Finish the order">
          <div className="card">
            <p className="muted">
              Fulfilment marks animals sold, reduces fish cohorts and finished feed stock once, and keeps the sale
              traceable. Cancellation follows the existing stock and audit rules.
            </p>
            <div className="btn-row">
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
        </Section>
      ) : null}

      <p>
        <Link className="btn secondary" href="/sales">
          Back to sales
        </Link>
      </p>
    </AppShell>
  );
}
