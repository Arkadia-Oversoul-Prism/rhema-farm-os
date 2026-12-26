import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { Badge, EmptyState, Section, Stat } from "@/components/ui";
import { requirePageActor } from "@/lib/session";
import { hasCapability, ROLE_LABELS } from "@/lib/permissions";
import { operationalSummary } from "@/lib/services/summary";
import { listDivisions } from "@/lib/services/organisation";
import { listIncidents, listUnits } from "@/lib/services/aquaculture";
import { listDailyReports, listTasks } from "@/lib/services/reports";
import { divisionHref } from "@/lib/divisions";
import { label, money, shortDate, today } from "@/lib/format";
import { statusTone } from "@/lib/status";

export const dynamic = "force-dynamic";

const ROLE_INTRO: Record<string, string> = {
  ADMIN: "Full authorised oversight of divisions, records, finance, access and audit.",
  EXECUTIVE: "Read-only oversight of operations, sales, finance and reports. Nothing is changed from this account.",
  OPERATIONS_MANAGER: "Record and update operations in every division assigned to you.",
  MARKETING: "Customer, product and order administration. Operational records stay read-only here."
};

type Attention = {
  key: string;
  title: string;
  detail: string;
  href: string;
  tone: "ok" | "warn" | "danger" | "info" | "neutral" | "brass";
  flag: string;
};

function startOfToday(): Date {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date;
}

export default async function HomePage() {
  const actor = await requirePageActor();
  const day = today();

  const summary = await operationalSummary(actor);
  const [divisions, units, incidents, tasks, reportsToday] = await Promise.all([
    listDivisions(actor),
    listUnits(actor, undefined, { includeHistorical: true }),
    listIncidents(actor),
    listTasks(actor),
    listDailyReports(actor, { from: day, to: day, limit: 200 })
  ]);

  const canWriteOps = hasCapability(actor, "ops:write");
  const canWriteSales = hasCapability(actor, "sales:write");
  const canSeeFinance = hasCapability(actor, "finance:read");
  const canReadAudit = hasCapability(actor, "audit:read");
  const canManage = hasCapability(actor, "user:manage");

  const activeUnits = units
    .map((unit) => {
      const activeCycles = unit.cycles.filter((cycle) => cycle.status === "ACTIVE" && cycle.endedAt === null);
      const historicalCycles = unit.cycles.filter((cycle) => !(cycle.status === "ACTIVE" && cycle.endedAt === null));
      return { ...unit, activeCycles, historicalCycles };
    })
    .filter((unit) => unit.activeCycles.length > 0 || unit.historicalCycles.length > 0);
  type ActiveUnit = (typeof activeUnits)[number];

  const activeFish = summary.aquaculture.cohorts.reduce((total, cohort) => total + cohort.currentQuantity, 0);
  const activeCohorts = summary.aquaculture.cohorts.length;
  const historicalCohorts = activeUnits.reduce(
    (total, unit) => total + unit.historicalCycles.reduce((count, cycle) => count + cycle.cohorts.length, 0),
    0
  );
  const openIncidents = incidents.filter((incident) => incident.status !== "RESOLVED");
  const overdueTasks = tasks.filter((task) => task.dueAt && task.dueAt < startOfToday());
  const outstandingTotal = summary.sales.outstandingOrders.reduce((total, order) => total + order.outstanding, 0);
  const reportedDivisionIds = new Set(reportsToday.map((report) => report.divisionId));
  const myReportedDivisionIds = new Set(
    reportsToday.filter((report) => report.author.id === actor.id).map((report) => report.divisionId)
  );
  const missingReports = divisions.filter((division) => !reportedDivisionIds.has(division.id));

  const quickActions: Array<{ href: string; title: string; detail: string; primary?: boolean }> = [];
  if (canWriteOps) {
    quickActions.push({
      href: "/operations/daily-report",
      title: "Record today's work",
      detail: "Division, a short note, optional evidence.",
      primary: true
    });
    quickActions.push({
      href: "/operations/aquaculture#actions",
      title: "Water / pump check",
      detail: "Log a pump, power or water observation."
    });
  }
  if (canWriteSales) {
    quickActions.push({
      href: "/sales#new-order",
      title: "New order",
      detail: "Enquiry, reservation or confirmed sale."
    });
  }
  if (canWriteOps) {
    quickActions.push({
      href: "/operations/rabbitry#register",
      title: "Register an animal",
      detail: "Rabbit or dog record with ownership."
    });
  }
  if (canSeeFinance) {
    quickActions.push({
      href: "/finance#transactions",
      title: "Finance register",
      detail: "Recorded income, expenses and verification."
    });
  }
  if (canManage) {
    quickActions.push({
      href: "/admin/historical-import",
      title: "Historical import",
      detail: "Governed preview, approval and archive."
    });
  }
  if (!canWriteOps && !canWriteSales) {
    quickActions.unshift(
      { href: "/operations", title: "Operations overview", detail: "Division activity and follow-ups." },
      { href: "/sales", title: "Sales", detail: "Orders, payments and outstanding balances." },
      { href: "/records", title: "Records", detail: "Ownership, reports and audit." }
    );
  }

  const attention: Attention[] = [];
  for (const incident of openIncidents.slice(0, 4)) {
    attention.push({
      key: `incident-${incident.id}`,
      title: label(incident.type),
      detail: `${incident.unit.name} · started ${shortDate(incident.startedAt)}`,
      href: `/operations/aquaculture/units/${incident.unit.id}`,
      tone: incident.status === "OPEN" ? "danger" : "warn",
      flag: incident.status === "OPEN" ? "Open incident" : "Monitoring"
    });
  }
  for (const task of overdueTasks.slice(0, 2)) {
    attention.push({
      key: `task-overdue-${task.id}`,
      title: task.title,
      detail: `${task.division.name} · due ${shortDate(task.dueAt)}`,
      href: "/operations#follow-ups",
      tone: "danger",
      flag: "Overdue"
    });
  }
  for (const order of summary.sales.outstandingOrders.slice(0, 2)) {
    attention.push({
      key: `order-${order.id}`,
      title: `${order.orderNumber} · ${order.customer}`,
      detail: `${money(order.outstanding)} still outstanding`,
      href: `/sales/orders/${order.id}`,
      tone: "warn",
      flag: label(order.status)
    });
  }
  if (summary.feed.lowIngredients.length > 0) {
    attention.push({
      key: "low-ingredients",
      title: `${summary.feed.lowIngredients.length} ingredient${summary.feed.lowIngredients.length === 1 ? "" : "s"} at or below reorder level`,
      detail: summary.feed.lowIngredients
        .slice(0, 3)
        .map((item) => item.name)
        .join(", "),
      href: "/operations/feed#ingredients",
      tone: "warn",
      flag: "Inventory"
    });
  }
  if (canWriteOps && missingReports.length > 0) {
    attention.push({
      key: "missing-reports",
      title: `No daily report recorded today in ${missingReports.length} division${missingReports.length === 1 ? "" : "s"}`,
      detail: missingReports
        .slice(0, 3)
        .map((division) => division.name)
        .join(", "),
      href: "/operations/daily-report",
      tone: "info",
      flag: "Reporting"
    });
  }
  if (summary.assets.pendingVerification > 0) {
    attention.push({
      key: "assets-pending",
      title: `${summary.assets.pendingVerification} asset${summary.assets.pendingVerification === 1 ? "" : "s"} awaiting ownership verification`,
      detail: `${summary.assets.churchOwned} asset${summary.assets.churchOwned === 1 ? "" : "s"} recorded as church-owned`,
      href: "/records#assets",
      tone: "brass",
      flag: "Stewardship"
    });
  }
  if (canSeeFinance && (summary.finance.unverifiedTransactions ?? 0) > 0) {
    attention.push({
      key: "unverified-transactions",
      title: `${summary.finance.unverifiedTransactions} recorded transaction${summary.finance.unverifiedTransactions === 1 ? "" : "s"} not yet verified`,
      detail: "Recorded totals only. Not an audited statement.",
      href: "/finance#transactions",
      tone: "info",
      flag: "Finance"
    });
  }
  if (canReadAudit && summary.reports.unreviewed > 0) {
    attention.push({
      key: "reports-unreviewed",
      title: `${summary.reports.unreviewed} daily report${summary.reports.unreviewed === 1 ? "" : "s"} awaiting management review`,
      detail: "Review keeps field reporting accountable.",
      href: "/records#reports",
      tone: "info",
      flag: "Review"
    });
  }

  const unitsByDivision = new Map<string, ActiveUnit[]>();
  for (const unit of activeUnits) {
    const list = unitsByDivision.get(unit.divisionId) ?? [];
    list.push(unit);
    unitsByDivision.set(unit.divisionId, list);
  }
  const incidentsByDivision = new Map<string, number>();
  for (const incident of openIncidents) {
    incidentsByDivision.set(incident.unit.divisionId, (incidentsByDivision.get(incident.unit.divisionId) ?? 0) + 1);
  }
  const tasksByDivision = new Map<string, number>();
  for (const task of tasks) {
    tasksByDivision.set(task.divisionId, (tasksByDivision.get(task.divisionId) ?? 0) + 1);
  }

  const isExecutive = actor.role === "EXECUTIVE";

  return (
    <AppShell
      actor={actor}
      eyebrow="Command centre"
      title={`Good day, ${actor.name.split(" ")[0]}`}
      subtitle={ROLE_INTRO[actor.role]}
      actions={
        <>
          <span className="badge brass">{ROLE_LABELS[actor.role]}</span>
          <span className="badge outline">
            {new Date().toLocaleDateString("en-NG", { weekday: "short", day: "numeric", month: "short" })}
          </span>
        </>
      }
    >
      <section className="hero" aria-label="Operational briefing">
        <p className="eyebrow">Today on the farm</p>
        <p className="promise">Every operation accounted for. Every record traceable. Every decision grounded in evidence.</p>
        <div className="hero-meta">
          <span>
            <b>{activeFish.toLocaleString("en-NG")}</b> fish in active cohorts
          </span>
          <span>
            <b>{openIncidents.length}</b> open incident{openIncidents.length === 1 ? "" : "s"}
          </span>
          <span>
            <b>{tasks.length}</b> open follow-up{tasks.length === 1 ? "" : "s"}
          </span>
          <span>
            <b>{summary.sales.openOrders}</b> open order{summary.sales.openOrders === 1 ? "" : "s"}
          </span>
          {canSeeFinance ? (
            <span>
              <b>{money(outstandingTotal)}</b> outstanding
            </span>
          ) : null}
        </div>
        <div className="div-chips">
          {divisions.map((division) => (
            <Link key={division.id} className="div-chip" href={divisionHref(division.name)}>
              <span className="code">{division.code}</span>
              <span>{division.name}</span>
            </Link>
          ))}
        </div>
      </section>

      {isExecutive ? (
        <div className="notice-band">
          <span className="ico" aria-hidden="true">◈</span>
          <div>
            <strong>Executive read-only view.</strong> Operations, sales, finance and reports are visible within your
            permissions. Asset ownership verification remains available; operational records cannot be changed from
            this account.
          </div>
        </div>
      ) : null}

      <div className="quick">
        {quickActions.map((action, index) => (
          <Link key={action.href} href={action.href} className={action.primary ? "primary" : undefined}>
            <span className="ico" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
            <span className="t">{action.title}</span>
            <span className="d">{action.detail}</span>
          </Link>
        ))}
      </div>

      <Section
        title="Needs attention"
        action={<Link href="/operations">Operations workspace →</Link>}
        hint="Drawn only from records you are authorised to see."
      >
        {attention.length === 0 ? (
          <EmptyState title="Nothing recorded as unresolved">
            Open incidents, overdue follow-ups and outstanding balances will appear here.
          </EmptyState>
        ) : (
          <ul className="record-list">
            {attention.slice(0, 8).map((item) => (
              <li key={item.key}>
                <Link className="record" href={item.href}>
                  <div className="record-top">
                    <div>
                      <div className="record-title">{item.title}</div>
                      <div className="record-sub">{item.detail}</div>
                    </div>
                    <Badge tone={item.tone}>{item.flag}</Badge>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="Your divisions"
        hint={canWriteOps ? "You can record work in every division listed here." : "Visible within your access grant."}
      >
        {divisions.length === 0 ? (
          <EmptyState title="No division assigned yet">Ask the administrator to grant division access.</EmptyState>
        ) : (
          <div className="grid two">
            {divisions.map((division) => {
              const divisionUnits = unitsByDivision.get(division.id) ?? [];
              const activeCycleCount = divisionUnits.reduce((total, unit) => total + unit.activeCycles.length, 0);
              const divisionFish = divisionUnits.reduce(
                (total, unit) =>
                  total +
                  unit.activeCycles.reduce(
                    (sum, cycle) => sum + cycle.cohorts.reduce((count, cohort) => count + cohort.currentQuantity, 0),
                    0
                  ),
                0
              );
              const isAquaculture = /fish|aqua/i.test(division.name);
              const reported = reportedDivisionIds.has(division.id);
              const divisionIncidents = incidentsByDivision.get(division.id) ?? 0;
              const divisionTasks = tasksByDivision.get(division.id) ?? 0;
              return (
                <div className="card" key={division.id}>
                  <div className="spread">
                    <div>
                      <Link href={divisionHref(division.name)} style={{ color: "inherit" }}>
                        <strong style={{ fontSize: 16 }}>
                          {division.name}
                        </strong>
                      </Link>
                      <div className="muted">
                        {division.code} · {division._count.animals} animal record{division._count.animals === 1 ? "" : "s"}
                      </div>
                    </div>
                    <Badge tone={reported ? "ok" : "warn"}>{reported ? "Reported today" : "No report today"}</Badge>
                  </div>
                  {isAquaculture && divisionUnits.length > 0 ? (
                    <div className="status-strip mt-2">
                      <div className="cell">
                        <div className="label">Active cycles</div>
                        <div className="val">{activeCycleCount}</div>
                      </div>
                      <div className="cell">
                        <div className="label">Fish</div>
                        <div className="val">{divisionFish.toLocaleString("en-NG")}</div>
                      </div>
                      <div className="cell">
                        <div className="label">Incidents</div>
                        <div className="val">{divisionIncidents}</div>
                      </div>
                      <div className="cell">
                        <div className="label">Follow-ups</div>
                        <div className="val">{divisionTasks}</div>
                      </div>
                    </div>
                  ) : (
                    <div className="row mt-2">
                      <Badge tone={divisionIncidents > 0 ? "danger" : "neutral"}>{divisionIncidents} open incident{divisionIncidents === 1 ? "" : "s"}</Badge>
                      <Badge tone={divisionTasks > 0 ? "warn" : "neutral"}>{divisionTasks} follow-up{divisionTasks === 1 ? "" : "s"}</Badge>
                      <Badge tone="outline">{division._count.reports} report{division._count.reports === 1 ? "" : "s"}</Badge>
                    </div>
                  )}
                  <div className="row mt-2">
                    <Link className="btn small secondary" href={divisionHref(division.name)}>
                      Open workspace
                    </Link>
                    {canWriteOps && !myReportedDivisionIds.has(division.id) ? (
                      <Link className="btn small ghost" href="/operations/daily-report">
                        Record today
                      </Link>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Section>

      <div className="grid split">
        <div>
          <Section
            title="Aquaculture"
            action={<Link href="/operations/aquaculture">Open aquaculture →</Link>}
            hint="Current stock counts only cohorts in a running cycle."
          >
            <div className="card">
              <div className="kpi-strip">
                <div className="kpi">
                  <span className="label">Active fish</span>
                  <span className="value">{activeFish.toLocaleString("en-NG")}</span>
                  <span className="hint">{activeCohorts} active cohort{activeCohorts === 1 ? "" : "s"}</span>
                </div>
                <div className="kpi">
                  <span className="label">Units</span>
                  <span className="value">{activeUnits.length}</span>
                  <span className="hint">{activeUnits.reduce((total, unit) => total + unit.activeCycles.length, 0)} active cycle(s)</span>
                </div>
                <div className="kpi">
                  <span className="label">Incidents</span>
                  <span className="value">{openIncidents.length}</span>
                  <span className="hint">Unresolved water, power or equipment</span>
                </div>
                <div className="kpi">
                  <span className="label">Historical</span>
                  <span className="value">{historicalCohorts}</span>
                  <span className="hint">Cohort balances kept out of current stock</span>
                </div>
              </div>
              {openIncidents.length > 0 ? (
                <ul className="list tight mt-2">
                  {openIncidents.slice(0, 3).map((incident) => (
                    <li key={incident.id}>
                      <div>
                        <span className="title">{label(incident.type)}</span>
                        <div className="muted">
                          {incident.unit.name} · {shortDate(incident.startedAt)}
                        </div>
                      </div>
                      <span className={incident.status === "OPEN" ? "badge red" : "badge warn"}>{label(incident.status)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="empty">No unresolved aquaculture incident.</p>
              )}
            </div>
          </Section>

          <Section
            title="Sales and farm shop"
            action={<Link href="/sales">Open sales →</Link>}
            hint="Orders stop at fulfilment; nothing is marked paid without a recorded payment."
          >
            <div className="card">
              {summary.sales.outstandingOrders.length === 0 ? (
                <EmptyState title="No outstanding balance">Recorded orders and balances will appear here.</EmptyState>
              ) : (
                <ul className="list">
                  {summary.sales.outstandingOrders.slice(0, 6).map((order) => (
                    <li key={order.id}>
                      <div>
                        <Link href={`/sales/orders/${order.id}`} className="title">
                          {order.orderNumber}
                        </Link>
                        <div className="muted">
                          {order.customer} · {label(order.status)}
                        </div>
                      </div>
                      <div className="right">
                        <div className="numeric">{money(order.outstanding)}</div>
                        <Badge tone={statusTone(order.status)}>{label(order.status)}</Badge>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Section>

          {canSeeFinance ? (
            <Section
              title="Money recorded"
              action={<Link href="/finance">Open finance →</Link>}
              hint="Recorded transactions only. This is not an audited account and does not compute profit."
            >
              <div className="card">
                <div className="grid three">
                  <Stat label="Recorded income, 30 days" value={money(summary.sales.totalsLast30Days.INCOME ?? 0)} />
                  <Stat label="Recorded expenses, 30 days" value={money(summary.sales.totalsLast30Days.EXPENSE ?? 0)} />
                  <Stat
                    label="Awaiting verification"
                    value={summary.finance.unverifiedTransactions ?? 0}
                    tone={(summary.finance.unverifiedTransactions ?? 0) > 0 ? "warn" : "ok"}
                  />
                </div>
              </div>
            </Section>
          ) : null}
        </div>

        <div>
          <Section title="Inventory attention" action={<Link href="/operations/feed#ingredients">Feed mill →</Link>}>
            <div className="card">
              {summary.feed.lowIngredients.length === 0 ? (
                <p className="empty">No ingredient is at or below its reorder level.</p>
              ) : (
                <ul className="list tight">
                  {summary.feed.lowIngredients.slice(0, 6).map((ingredient) => (
                    <li key={ingredient.id}>
                      <div>
                        <span className="title">{ingredient.name}</span>
                        <div className="muted">
                          balance {ingredient.balance.toFixed(2)} {ingredient.unit}
                        </div>
                      </div>
                      <Badge tone="warn">
                        reorder {ingredient.reorderLevel?.toFixed(2)} {ingredient.unit}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
              <div className="divider" />
              <div className="between">
                <span className="muted">Finished feed stock</span>
                <strong className="numeric">
                  {summary.feed.finishedGoods.reduce((total, good) => total + good.balance, 0).toFixed(1)} kg
                </strong>
              </div>
            </div>
          </Section>

          <Section title="Open follow-ups" action={<Link href="/operations#follow-ups">Manage →</Link>}>
            <div className="card">
              {tasks.length === 0 ? (
                <p className="empty">No open follow-up.</p>
              ) : (
                <ul className="list tight">
                  {tasks.slice(0, 5).map((task) => (
                    <li key={task.id}>
                      <div>
                        <span className="title">{task.title}</span>
                        <div className="muted">
                          {task.division.name}
                          {task.dueAt ? ` · due ${shortDate(task.dueAt)}` : ""}
                        </div>
                      </div>
                      {task.dueAt && task.dueAt < startOfToday() ? <Badge tone="danger">overdue</Badge> : <Badge tone="warn">open</Badge>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Section>

          <Section title="Recent daily reports" action={<Link href="/operations/daily-report">Submit →</Link>}>
            <div className="card">
              {summary.reports.recent.length === 0 ? (
                <p className="empty">No daily report recorded yet.</p>
              ) : (
                <ul className="list tight">
                  {summary.reports.recent.map((report) => (
                    <li key={report.id}>
                      <div>
                        <span className="title">{report.division.name}</span>
                        <div className="muted">
                          {report.author.name} · {shortDate(report.reportDate)}
                        </div>
                      </div>
                      <Badge tone={statusTone(report.status)}>{label(report.status)}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Section>

          {canReadAudit ? (
            <Section title="Recent audited actions" action={<Link href="/records#audit">Audit trail →</Link>}>
              <div className="card">
                {summary.audit.length === 0 ? (
                  <p className="empty">No audit event recorded.</p>
                ) : (
                  <ul className="timeline">
                    {summary.audit.slice(0, 6).map((event) => (
                      <li key={event.id}>
                        <div className="t-title">{event.action.replaceAll(".", " · ")}</div>
                        <div className="t-meta">
                          {event.actor?.name ?? "System"} · {event.entityType} ·{" "}
                          {event.createdAt.toISOString().slice(0, 16).replace("T", " ")}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Section>
          ) : null}
        </div>
      </div>
    </AppShell>
  );
}
