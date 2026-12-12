import { AppShell } from "@/components/AppShell";
import { Notice } from "@/components/Notice";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions, listLocations } from "@/lib/services/organisation";
import { listDailyReports } from "@/lib/services/reports";
import { submitDailyReportAction } from "@/app/actions";
import { shortDate, today } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function DailyReportPage({
  searchParams
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const actor = await requirePageActor("ops:read");
  const { ok, error } = await searchParams;
  const [divisions, locations, mine] = await Promise.all([
    listDivisions(actor),
    listLocations(actor),
    listDailyReports(actor, { authorId: actor.id, limit: 10 })
  ]);
  const canWrite = hasCapability(actor, "ops:write");

  return (
    <AppShell
      actor={actor}
      title="Daily report"
      subtitle="A few lines is enough. Record only what happened; leave anything you are unsure about blank."
    >
      <Notice ok={ok} error={error} />

      {canWrite ? (
        <div className="card">
          <form action={submitDailyReportAction}>
            <div className="form-grid two">
              <div>
                <label htmlFor="divisionId">Division</label>
                <select id="divisionId" name="divisionId" required defaultValue={divisions[0]?.id}>
                  {divisions.map((division) => (
                    <option key={division.id} value={division.id}>
                      {division.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="locationId">Location (optional)</label>
                <select id="locationId" name="locationId" defaultValue="">
                  <option value="">Not specified</option>
                  {locations.map((location) => (
                    <option key={location.id} value={location.id}>
                      {location.division.name} — {location.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="reportDate">Date</label>
                <input id="reportDate" name="reportDate" type="date" defaultValue={today()} />
              </div>
              <div>
                <label htmlFor="photo">Photograph (optional)</label>
                <input id="photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" />
              </div>
            </div>

            <label htmlFor="workCompleted">Work completed</label>
            <textarea id="workCompleted" name="workCompleted" placeholder="What did you finish today?" />

            <div className="form-grid two">
              <div>
                <label htmlFor="births">Births (optional)</label>
                <input id="births" name="births" type="number" min={0} inputMode="numeric" />
              </div>
              <div>
                <label htmlFor="mortality">Mortality (optional)</label>
                <input id="mortality" name="mortality" type="number" min={0} inputMode="numeric" />
              </div>
            </div>

            <label htmlFor="productionNotes">Production or stock changes</label>
            <textarea id="productionNotes" name="productionNotes" />

            <label htmlFor="healthIssues">Health issues</label>
            <textarea id="healthIssues" name="healthIssues" />

            <label htmlFor="waterPowerIncidents">Water or power incidents</label>
            <textarea id="waterPowerIncidents" name="waterPowerIncidents" />

            <label htmlFor="ordersDeliveries">Orders or deliveries</label>
            <textarea id="ordersDeliveries" name="ordersDeliveries" />

            <label htmlFor="suppliesRequired">Supplies required</label>
            <textarea id="suppliesRequired" name="suppliesRequired" />

            <label htmlFor="outstandingProblems">Still unresolved</label>
            <textarea id="outstandingProblems" name="outstandingProblems" />

            <label htmlFor="notes">Other notes</label>
            <textarea id="notes" name="notes" />

            <button className="btn" type="submit" style={{ marginTop: 14, width: "100%" }}>
              Submit report
            </button>
          </form>
        </div>
      ) : (
        <div className="card">
          <p className="empty">Your account can read operations but not submit reports.</p>
        </div>
      )}

      <h2>Your recent reports</h2>
      <div className="card">
        {mine.length === 0 ? (
          <p className="empty">You have not submitted a report yet.</p>
        ) : (
          <ul className="list">
            {mine.map((report) => (
              <li key={report.id}>
                <div>
                  <strong>{report.division.name}</strong>
                  <div className="muted">{shortDate(report.reportDate)}</div>
                  {report.workCompleted ? <div>{report.workCompleted.slice(0, 160)}</div> : null}
                  {report.media.length > 0 ? (
                    <div className="row" style={{ marginTop: 6 }}>
                      {report.media.map((item) => (
                        <a key={item.id} className="badge" href={`/api/media/${item.id}`} target="_blank" rel="noreferrer">
                          Attachment
                        </a>
                      ))}
                    </div>
                  ) : null}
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
