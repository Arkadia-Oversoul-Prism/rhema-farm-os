import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { Notice } from "@/components/Notice";
import { Badge, EmptyState, Section } from "@/components/ui";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import { listDailyReports, listTasks } from "@/lib/services/reports";
import { listIncidents, listUnits } from "@/lib/services/aquaculture";
import { listAnimalGroups } from "@/lib/services/animals";
import { addTaskAction, completeTaskAction } from "@/app/actions";
import { divisionHref } from "@/lib/divisions";
import { label, shortDate, today } from "@/lib/format";
import { statusTone } from "@/lib/status";

export const dynamic = "force-dynamic";

function startOfToday(): Date {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date;
}

export default async function OperationsPage({
  searchParams
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const actor = await requirePageActor("ops:read");
  const { ok, error } = await searchParams;
  const canWrite = hasCapability(actor, "ops:write");

  const [divisions, units, incidents, tasks, reportsToday, reports] = await Promise.all([
    listDivisions(actor),
    listUnits(actor, undefined, { includeHistorical: true }),
    listIncidents(actor),
    listTasks(actor),
    listDailyReports(actor, { from: today(), to: today(), limit: 200 }),
    listDailyReports(actor, { limit: 6 })
  ]);
  const groups = await listAnimalGroups(actor);

  const openIncidents = incidents.filter((incident) => incident.status !== "RESOLVED");
  const overdue = tasks.filter((task) => task.dueAt && task.dueAt < startOfToday());
  const reportedToday = new Map<string, { author: string; status: string }>();
  for (const report of reportsToday) {
    reportedToday.set(report.divisionId, { author: report.author.name, status: report.status });
  }

  return (
    <AppShell
      actor={actor}
      eyebrow="Operations"
      title="Operations workspace"
      subtitle="What is active, what needs recording, and who owns the next action."
      actions={
        <>
          {canWrite ? (
            <Link className="btn small" href="/operations/daily-report">
              Record today&apos;s work
            </Link>
          ) : null}
          <Link className="btn small secondary" href="/archive">
            Historical archive
          </Link>
        </>
      }
    >
      <Notice ok={ok} error={error} />

      <div className="quick">
        <Link href="/operations/daily-report" className="primary">
          <span className="ico" aria-hidden="true">01</span>
          <span className="t">Daily report</span>
          <span className="d">The day&apos;s work, problems and evidence.</span>
        </Link>
        <Link href="/operations/rabbitry">
          <span className="ico" aria-hidden="true">02</span>
          <span className="t">Rabbitry</span>
          <span className="d">Individual rabbits, groups and litters.</span>
        </Link>
        <Link href="/operations/aquaculture">
          <span className="ico" aria-hidden="true">03</span>
          <span className="t">Aquaculture</span>
          <span className="d">Units, cycles, cohorts and field checks.</span>
        </Link>
        <Link href="/operations/canine">
          <span className="ico" aria-hidden="true">04</span>
          <span className="t">Canine</span>
          <span className="d">Dogs, parentage and health history.</span>
        </Link>
        <Link href="/operations/feed">
          <span className="ico" aria-hidden="true">05</span>
          <span className="t">Feed mill</span>
          <span className="d">Ingredients, batches and finished stock.</span>
        </Link>
        <Link href="/sales">
          <span className="ico" aria-hidden="true">06</span>
          <span className="t">Farm shop</span>
          <span className="d">Orders, payments and delivery.</span>
        </Link>
        <Link href="/operations/facilities">
          <span className="ico" aria-hidden="true">07</span>
          <span className="t">Land &amp; facilities</span>
          <span className="d">The site register and the work recorded against it.</span>
        </Link>
      </div>

      <Section
        title="Division workspaces"
        hint="Each division keeps its own lifecycle. These are not interchangeable inventory lists."
      >
        {divisions.length === 0 ? (
          <EmptyState title="No division assigned">Ask the administrator to grant division access.</EmptyState>
        ) : (
          <div className="grid two">
            {divisions.map((division) => {
              const divisionUnits = units.filter((unit) => unit.divisionId === division.id);
              const activeCycles = divisionUnits.flatMap((unit) =>
                unit.cycles.filter((cycle) => cycle.status === "ACTIVE" && cycle.endedAt === null)
              );
              const historicalCycles = divisionUnits.flatMap((unit) =>
                unit.cycles.filter((cycle) => !(cycle.status === "ACTIVE" && cycle.endedAt === null))
              );
              const fish = activeCycles.reduce(
                (total, cycle) => total + cycle.cohorts.reduce((sum, cohort) => sum + cohort.currentQuantity, 0),
                0
              );
              const divisionIncidents = openIncidents.filter((incident) => incident.unit.divisionId === division.id);
              const divisionTasks = tasks.filter((task) => task.divisionId === division.id);
              const divisionOverdue = overdue.filter((task) => task.divisionId === division.id);
              const report = reportedToday.get(division.id);
              const isAquaculture = /fish|aqua/i.test(division.name);
              const divisionGroups = groups.filter((group) => group.divisionId === division.id);

              return (
                <div className="card" key={division.id}>
                  <div className="spread">
                    <div>
                      <div className="muted-sm">
                        {division.code} · {division._count.locations} location{division._count.locations === 1 ? "" : "s"}
                      </div>
                      <strong style={{ fontSize: 17 }}>
                        {division.name}
                      </strong>
                    </div>
                    <Badge tone={report ? statusTone(report.status) : "warn"}>
                      {report ? `Reported · ${label(report.status)}` : "No report today"}
                    </Badge>
                  </div>

                  <div className="status-strip mt-2">
                    <div className="cell">
                      <div className="label">Animals</div>
                      <div className="val">{division._count.animals + divisionGroups.reduce((total, group) => total + group.count, 0)}</div>
                    </div>
                    <div className="cell">
                      <div className="label">{isAquaculture ? "Active fish" : "Active cycles"}</div>
                      <div className="val">{isAquaculture ? fish.toLocaleString("en-NG") : activeCycles.length}</div>
                    </div>
                    <div className="cell">
                      <div className="label">Incidents</div>
                      <div className="val">{divisionIncidents.length}</div>
                    </div>
                    <div className="cell">
                      <div className="label">Follow-ups</div>
                      <div className="val">{divisionTasks.length}</div>
                    </div>
                  </div>

                  <div className="row mt-2">
                    {divisionOverdue.length > 0 ? <Badge tone="danger">{divisionOverdue.length} overdue</Badge> : null}
                    {historicalCycles.length > 0 ? (
                      <Badge tone="outline">{historicalCycles.length} historical/planned cycle(s)</Badge>
                    ) : null}
                    {report ? <span className="muted-sm">by {report.author}</span> : null}
                  </div>

                  <div className="row mt-2">
                    <Link className="btn small secondary" href={divisionHref(division.name)}>
                      Open {division.name}
                    </Link>
                    {canWrite ? (
                      <Link className="btn small ghost" href="/operations/daily-report">
                        Record work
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
            title="Follow-ups"
            id="follow-ups"
            hint="The next action and the person who owns it, kept in one place."
          >
            <div className="card">
              {tasks.length === 0 ? (
                <p className="empty">No open follow-up.</p>
              ) : (
                <ul className="list">
                  {tasks.map((task) => {
                    const isOverdue = Boolean(task.dueAt && task.dueAt < startOfToday());
                    return (
                      <li key={task.id}>
                        <div>
                          <span className="title">{task.title}</span>
                          <div className="muted">
                            {task.division.name}
                            {task.dueAt ? ` · due ${shortDate(task.dueAt)}` : " · no due date"}
                          </div>
                        </div>
                        <div className="row">
                          <Badge tone={isOverdue ? "danger" : "warn"}>{isOverdue ? "overdue" : task.status === "IN_PROGRESS" ? "in progress" : "open"}</Badge>
                          {canWrite ? (
                            <form action={completeTaskAction}>
                              <input type="hidden" name="id" value={task.id} />
                              <button className="btn small secondary" type="submit">
                                Done
                              </button>
                            </form>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}

              {canWrite ? (
                <details>
                  <summary>Add a follow-up</summary>
                  <form action={addTaskAction}>
                    <label htmlFor="task-division">Division</label>
                    <select id="task-division" name="divisionId" required defaultValue={divisions[0]?.id}>
                      {divisions.map((division) => (
                        <option key={division.id} value={division.id}>
                          {division.name}
                        </option>
                      ))}
                    </select>
                    <label htmlFor="task-title">What needs doing</label>
                    <input id="task-title" name="title" required maxLength={200} />
                    <label htmlFor="task-due">Due (optional)</label>
                    <input id="task-due" name="dueAt" type="date" />
                    <button className="btn" type="submit" style={{ marginTop: 12 }}>
                      Save follow-up
                    </button>
                  </form>
                </details>
              ) : null}
            </div>
          </Section>

          <Section
            title="Unresolved incidents"
            action={<Link href="/operations/aquaculture#incidents">Aquaculture incidents →</Link>}
          >
            <div className="card">
              {openIncidents.length === 0 ? (
                <p className="empty">No unresolved incident.</p>
              ) : (
                <ul className="record-list">
                  {openIncidents.slice(0, 8).map((incident) => (
                    <li key={incident.id}>
                      <Link className="record" href={`/operations/aquaculture/units/${incident.unit.id}`}>
                        <div className="record-top">
                          <div>
                            <div className="record-title">{label(incident.type)}</div>
                            <div className="record-sub">{incident.unit.name}</div>
                          </div>
                          <Badge tone={incident.status === "OPEN" ? "danger" : "warn"}>{label(incident.status)}</Badge>
                        </div>
                        <div className="record-meta">
                          <span>Started {shortDate(incident.startedAt)}</span>
                          {incident.cohort ? <span>Cohort {incident.cohort.label}</span> : null}
                          <span>{incident.evidence.length} evidence file(s)</span>
                        </div>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Section>
        </div>

        <div>
          <Section title="Recent daily reports" action={<Link href="/records#reports">Archive →</Link>}>
            <div className="card">
              {reports.length === 0 ? (
                <p className="empty">No report yet.</p>
              ) : (
                <ul className="list tight">
                  {reports.map((report) => (
                    <li key={report.id}>
                      <div>
                        <span className="title">{report.division.name}</span>
                        <div className="muted">
                          {report.author.name} · {shortDate(report.reportDate)}
                        </div>
                        {report.outstandingProblems ? (
                          <div className="muted">Unresolved: {report.outstandingProblems.slice(0, 80)}</div>
                        ) : null}
                      </div>
                      <Badge tone={statusTone(report.status)}>{label(report.status)}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </Section>

          <Section title="Reporting discipline" hint="A division without a report today is visible, not hidden.">
            <div className="card">
              <ul className="list tight">
                {divisions.map((division) => {
                  const report = reportedToday.get(division.id);
                  return (
                    <li key={division.id}>
                      <div>
                        <span className="title">{division.name}</span>
                        <div className="muted">{report ? `Submitted by ${report.author}` : "No report recorded today"}</div>
                      </div>
                      <Badge tone={report ? "ok" : "warn"}>{report ? "covered" : "outstanding"}</Badge>
                    </li>
                  );
                })}
              </ul>
            </div>
          </Section>
        </div>
      </div>
    </AppShell>
  );
}
