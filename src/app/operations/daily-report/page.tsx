import { AppShell } from "@/components/AppShell";
import { Detail } from "@/components/Detail";
import { Notice } from "@/components/Notice";
import { Badge, EmptyState, Section } from "@/components/ui";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions, listLocations } from "@/lib/services/organisation";
import { listDailyReports } from "@/lib/services/reports";
import { submitDailyReportAction } from "@/app/actions";
import { label, shortDate, today } from "@/lib/format";
import { statusTone } from "@/lib/status";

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
    listDailyReports(actor, { authorId: actor.id, limit: 15 })
  ]);
  const canWrite = hasCapability(actor, "ops:write");

  return (
    <AppShell
      actor={actor}
      eyebrow="Operations · Reporting"
      title="Daily report"
      subtitle="A few lines is enough. Record what happened; leave anything you are unsure about blank."
      crumbs={[
        { href: "/operations", label: "Operations" },
        { label: "Daily report" }
      ]}
    >
      <Notice ok={ok} error={error} message="Report submitted. Management can now review it." />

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
                <label htmlFor="reportDate">Date</label>
                <input id="reportDate" name="reportDate" type="date" defaultValue={today()} />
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
                <label htmlFor="photo">Photograph or PDF (optional)</label>
                <input id="photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" />
              </div>
            </div>

            <label htmlFor="workCompleted">What did you finish today?</label>
            <textarea id="workCompleted" name="workCompleted" placeholder="A few lines is enough." />

            <label htmlFor="outstandingProblems">Still unresolved</label>
            <textarea id="outstandingProblems" name="outstandingProblems" placeholder="Problems that still need attention." />

            <Detail id="report-more" summary="Add more detail (optional)">
              <div className="form-grid two">
                <div>
                  <label htmlFor="births">Births</label>
                  <input id="births" name="births" type="number" min={0} inputMode="numeric" placeholder="Leave blank if none recorded" />
                </div>
                <div>
                  <label htmlFor="mortality">Mortality</label>
                  <input
                    id="mortality"
                    name="mortality"
                    type="number"
                    min={0}
                    inputMode="numeric"
                    placeholder="Leave blank if not recorded"
                  />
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
              <label htmlFor="notes">Other notes</label>
              <textarea id="notes" name="notes" />
            </Detail>

            <button className="btn wide mt-2" type="submit">
              Submit report
            </button>
            <p className="muted">
              Unknown values stay blank. Do not enter 0 unless the count was actually taken and was zero.
            </p>
          </form>
        </div>
      ) : (
        <div className="card">
          <p className="empty">Your account can read operations but not submit reports.</p>
        </div>
      )}

      <Section title="Your recent reports" hint="Retrieve what you submitted, with any evidence.">
        <div className="card">
          {mine.length === 0 ? (
            <EmptyState title="You have not submitted a report yet">The first report takes under a minute.</EmptyState>
          ) : (
            <ul className="list">
              {mine.map((report) => (
                <li key={report.id}>
                  <div>
                    <span className="title">{report.division.name}</span>
                    <div className="muted">
                      {shortDate(report.reportDate)}
                      {report.location ? ` · ${report.location.name}` : ""}
                    </div>
                    {report.workCompleted ? <div>{report.workCompleted.slice(0, 200)}</div> : null}
                    {report.outstandingProblems ? (
                      <div className="muted">Unresolved: {report.outstandingProblems.slice(0, 160)}</div>
                    ) : null}
                    {report.media.length > 0 ? (
                      <div className="row mt-1">
                        {report.media.map((item) => (
                          <a key={item.id} className="badge" href={`/api/media/${item.id}`} target="_blank" rel="noreferrer">
                            Attachment
                          </a>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <Badge tone={statusTone(report.status)}>{label(report.status)}</Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Section>
    </AppShell>
  );
}
