import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { operationalSummary } from "@/lib/services/summary";

export const dynamic = "force-dynamic";

function money(value: number): string {
  return `₦${value.toLocaleString("en-NG", { maximumFractionDigits: 0 })}`;
}

export default async function HomePage() {
  const actor = await requirePageActor();
  const summary = await operationalSummary(actor);

  const animalTotal = summary.animals.byStatus.reduce((total, row) => total + row.count, 0);
  const fishTotal = summary.aquaculture.cohorts.reduce((total, cohort) => total + cohort.currentQuantity, 0);
  const openProblems = summary.reports.recent.filter((report) => report.outstandingProblems).length;

  return (
    <AppShell
      actor={actor}
      title={`Good day, ${actor.name.split(" ")[0]}`}
      subtitle="What needs attention on the farm today."
    >
      <div className="quick">
        <Link href="/operations/daily-report">📝 Record today&apos;s work</Link>
        <Link href="/operations/aquaculture">💧 Water / power incident</Link>
        <Link href="/sales">🧾 New sale</Link>
        <Link href="/operations/rabbitry">🐇 Add animal</Link>
      </div>

      <h2>Your divisions</h2>
      <div className="grid three">
        {summary.divisions.map((division) => (
          <div className="stat" key={division.id}>
            <b>{division.code}</b>
            <span>{division.name}</span>
          </div>
        ))}
        {summary.divisions.length === 0 ? <p className="empty">No division has been assigned to you yet.</p> : null}
      </div>

      <h2>At a glance</h2>
      <div className="grid three">
        <div className="stat">
          <b>{animalTotal}</b>
          <span>Animals on record</span>
        </div>
        <div className="stat">
          <b>{fishTotal.toLocaleString("en-NG")}</b>
          <span>Fish in active cohorts</span>
        </div>
        <div className="stat">
          <b>{summary.aquaculture.openIncidents.length}</b>
          <span>Open water / power incidents</span>
        </div>
        <div className="stat">
          <b>{summary.sales.openOrders}</b>
          <span>Open orders</span>
        </div>
        <div className="stat">
          <b>{money(summary.sales.outstandingOrders.reduce((total, order) => total + order.outstanding, 0))}</b>
          <span>Outstanding balances</span>
        </div>
        <div className="stat">
          <b>{summary.tasks.length}</b>
          <span>Open follow-ups</span>
        </div>
      </div>

      <h2>Needs attention</h2>
      <div className="card">
        {summary.aquaculture.openIncidents.length === 0 && summary.sales.outstandingOrders.length === 0 && openProblems === 0 ? (
          <p className="empty">Nothing recorded as unresolved.</p>
        ) : (
          <ul className="list">
            {summary.aquaculture.openIncidents.map((incident) => (
              <li key={incident.id}>
                <div>
                  <strong>{incident.type.replaceAll("_", " ")}</strong>
                  <div className="muted">
                    {incident.unit.name} · {incident.unit.division.name} · started{" "}
                    {incident.startedAt.toISOString().slice(0, 10)}
                  </div>
                </div>
                <span className={incident.status === "OPEN" ? "badge red" : "badge warn"}>{incident.status}</span>
              </li>
            ))}
            {summary.sales.outstandingOrders.slice(0, 5).map((order) => (
              <li key={order.id}>
                <div>
                  <strong>{order.orderNumber}</strong>
                  <div className="muted">
                    {order.customer} · {order.status.replaceAll("_", " ")}
                  </div>
                </div>
                <span className="badge warn">{money(order.outstanding)} due</span>
              </li>
            ))}
            {summary.reports.recent
              .filter((report) => report.outstandingProblems)
              .slice(0, 3)
              .map((report) => (
                <li key={report.id}>
                  <div>
                    <strong>{report.division.name}</strong>
                    <div className="muted">{report.outstandingProblems}</div>
                  </div>
                  <span className="badge">Report</span>
                </li>
              ))}
          </ul>
        )}
      </div>

      <h2>Recent reports</h2>
      <div className="card">
        {summary.reports.recent.length === 0 ? (
          <p className="empty">No daily reports yet.</p>
        ) : (
          <ul className="list">
            {summary.reports.recent.map((report) => (
              <li key={report.id}>
                <div>
                  <strong>{report.division.name}</strong>
                  <div className="muted">
                    {report.author.name} · {report.reportDate.toISOString().slice(0, 10)}
                  </div>
                </div>
                <span className="badge">{report.status}</span>
              </li>
            ))}
          </ul>
        )}
        <Link className="btn secondary" href="/operations/daily-report" style={{ marginTop: 10 }}>
          Submit a daily report
        </Link>
      </div>

      {hasCapability(actor, "finance:read") ? (
        <>
          <h2>Money recorded in the last 30 days</h2>
          <div className="grid three">
            <div className="stat">
              <b>{money(summary.sales.totalsLast30Days.INCOME ?? 0)}</b>
              <span>Recorded income</span>
            </div>
            <div className="stat">
              <b>{money(summary.sales.totalsLast30Days.EXPENSE ?? 0)}</b>
              <span>Recorded expenses</span>
            </div>
            <div className="stat">
              <b>{summary.finance.unverifiedTransactions ?? 0}</b>
              <span>Not yet verified</span>
            </div>
          </div>
          <p className="muted">
            These figures come from recorded transactions only. They are not an audited account.
          </p>
        </>
      ) : null}
    </AppShell>
  );
}
