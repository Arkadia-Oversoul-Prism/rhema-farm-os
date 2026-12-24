import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { Notice } from "@/components/Notice";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import { listDailyReports, listTasks } from "@/lib/services/reports";
import { addTaskAction, completeTaskAction } from "@/app/actions";
import { shortDate } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function OperationsPage({
  searchParams
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const actor = await requirePageActor("ops:read");
  const { ok, error } = await searchParams;
  const [divisions, tasks, reports] = await Promise.all([
    listDivisions(actor),
    listTasks(actor),
    listDailyReports(actor, { limit: 5 })
  ]);
  const canWrite = hasCapability(actor, "ops:write");

  return (
    <AppShell actor={actor} title="Operations" subtitle="Record what happened, and see what is still open.">
      <Notice ok={ok} error={error} />

      <div className="quick">
        <Link href="/operations/daily-report">📝 Daily report</Link>
        <Link href="/operations/rabbitry">🐇 Rabbitry</Link>
        <Link href="/operations/aquaculture">🐟 Aquaculture</Link>
        <Link href="/operations/canine">🐕 Canine</Link>
        <Link href="/operations/feed">🌾 Feed mill</Link>
        <Link href="/records">🗂 Records</Link>
        <Link href="/archive">▦ Historical archive</Link>
      </div>

      <h2>Follow-ups</h2>
      <div className="card">
        {tasks.length === 0 ? (
          <p className="empty">No open follow-ups.</p>
        ) : (
          <ul className="list">
            {tasks.map((task) => (
              <li key={task.id}>
                <div>
                  <strong>{task.title}</strong>
                  <div className="muted">
                    {task.division.name}
                    {task.dueAt ? ` · due ${shortDate(task.dueAt)}` : ""}
                  </div>
                </div>
                {canWrite ? (
                  <form action={completeTaskAction}>
                    <input type="hidden" name="id" value={task.id} />
                    <button className="btn small secondary" type="submit">
                      Done
                    </button>
                  </form>
                ) : (
                  <span className="badge">{task.status}</span>
                )}
              </li>
            ))}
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

      <h2>Recent daily reports</h2>
      <div className="card">
        {reports.length === 0 ? (
          <p className="empty">No reports yet.</p>
        ) : (
          <ul className="list">
            {reports.map((report) => (
              <li key={report.id}>
                <div>
                  <strong>{report.division.name}</strong>
                  <div className="muted">
                    {report.author.name} · {shortDate(report.reportDate)}
                  </div>
                  {report.workCompleted ? <div className="muted">{report.workCompleted.slice(0, 120)}</div> : null}
                </div>
                <span className="badge">{report.status}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </AppShell>
  );
}
