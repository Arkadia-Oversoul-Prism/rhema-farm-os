import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { Detail } from "@/components/Detail";
import { Notice } from "@/components/Notice";
import { Badge, EmptyState, Section } from "@/components/ui";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import { listAssets } from "@/lib/services/assets";
import { listAnimalGroups } from "@/lib/services/animals";
import { listDailyReports } from "@/lib/services/reports";
import { prisma } from "@/lib/db";
import { addAssetAction, reviewReportAction, verifyAssetAction } from "@/app/actions";
import { label, shortDate } from "@/lib/format";
import { statusTone } from "@/lib/status";

export const dynamic = "force-dynamic";

type RecordsSearch = {
  ok?: string;
  error?: string;
  divisionId?: string;
  from?: string;
  to?: string;
  status?: string;
  authorId?: string;
};

export default async function RecordsPage({ searchParams }: { searchParams: Promise<RecordsSearch> }) {
  const actor = await requirePageActor("ops:read");
  const params = await searchParams;
  const { ok, error } = params;
  const canWriteAssets = hasCapability(actor, "asset:write");
  const canVerify = hasCapability(actor, "asset:verify");
  const canReviewReports = hasCapability(actor, "reports:read:all");

  const [divisions, assets, groups, allReports] = await Promise.all([
    listDivisions(actor),
    listAssets(actor),
    listAnimalGroups(actor),
    listDailyReports(actor, { limit: 200 })
  ]);

  const divisionId = params.divisionId && divisions.some((division) => division.id === params.divisionId) ? params.divisionId : undefined;
  const status = params.status === "SUBMITTED" || params.status === "REVIEWED" ? params.status : undefined;
  const authorIds = new Set(allReports.map((report) => report.author.id));
  const authorId = params.authorId && authorIds.has(params.authorId) ? params.authorId : undefined;

  const reports = await listDailyReports(actor, {
    limit: 60,
    ...(divisionId ? { divisionId } : {}),
    ...(status ? { status } : {}),
    ...(authorId ? { authorId } : {}),
    ...(params.from ? { from: params.from } : {}),
    ...(params.to ? { to: params.to } : {})
  });
  const authors = [...new Map(allReports.map((report) => [report.author.id, report.author.name])).entries()];

  const audit = canReviewReports
    ? await prisma.auditEvent.findMany({ orderBy: { createdAt: "desc" }, take: 40, include: { actor: { select: { name: true } } } })
    : [];

  const pendingAssets = assets.filter((asset) => asset.verificationStatus === "PENDING").length;
  const churchAssets = assets.filter((asset) => asset.ownerType === "CHURCH").length;
  const reportsWithProblems = reports.filter((report) => report.outstandingProblems).length;

  return (
    <AppShell
      actor={actor}
      eyebrow="Records"
      title="Records and evidence"
      subtitle="Ownership, custody, field reports and the audit trail — discoverable by division, date and record type."
      crumbs={[{ label: "Records" }]}
      actions={<Link className="btn small secondary" href="/archive">Historical archive</Link>}
    >
      <Notice ok={ok} error={error} />

      <div className="kpi-strip">
        <div className="kpi">
          <span className="label">Assets</span>
          <span className="value">{assets.length}</span>
          <span className="hint">{pendingAssets} awaiting verification</span>
        </div>
        <div className="kpi">
          <span className="label">Church-owned</span>
          <span className="value">{churchAssets}</span>
          <span className="hint">Never auto-converted to company ownership</span>
        </div>
        <div className="kpi">
          <span className="label">Daily reports</span>
          <span className="value">{reports.length}</span>
          <span className="hint">On this view · {reportsWithProblems} with unresolved problems</span>
        </div>
        <div className="kpi">
          <span className="label">Group stock</span>
          <span className="value">{groups.reduce((total, group) => total + group.count, 0)}</span>
          <span className="hint">{groups.length} group record(s)</span>
        </div>
      </div>

      <div className="card">
        <div className="muted-sm mb-1">Browse record type</div>
        <div className="segmented">
          <a href="#assets">Assets and ownership</a>
          <a href="#reports">Daily reports</a>
          <a href="#groups">Group stock</a>
          {canReviewReports ? <a href="#audit">Audit trail</a> : null}
          <Link href="/archive">Historical archive</Link>
        </div>
      </div>

      <Section
        title="Assets and ownership"
        id="assets"
        hint="Ownership, custody and permission to use are different things. Verification requires evidence."
      >
        <div className="stack">
          {assets.length === 0 ? (
            <div className="card">
              <EmptyState title="No asset recorded">Record land, equipment, vehicles or animals held as institutional assets.</EmptyState>
            </div>
          ) : null}
          {assets.map((asset) => (
            <div key={asset.id} className="card">
              <div className="spread">
                <div>
                  <strong style={{ fontSize: 16 }}>{asset.name}</strong>
                  <div className="muted">
                    {asset.category}
                    {asset.identifier ? ` · ${asset.identifier}` : ""}
                    {asset.division ? ` · ${asset.division.name}` : " · Organisation-wide"}
                  </div>
                </div>
                <Badge tone={statusTone(asset.verificationStatus)}>{label(asset.verificationStatus)}</Badge>
              </div>

              <div className="status-strip mt-2">
                <div className="cell">
                  <div className="label">Ownership</div>
                  <div className="val" style={{ fontSize: 15 }}>
                    {label(asset.ownerType)}
                  </div>
                  <div className="muted-sm">{asset.ownerName ?? "Owner name not recorded"}</div>
                </div>
                <div className="cell">
                  <div className="label">Custodian</div>
                  <div className="val" style={{ fontSize: 15 }}>
                    {asset.custodianName ?? "—"}
                  </div>
                  <div className="muted-sm">Holds or operates it</div>
                </div>
                <div className="cell">
                  <div className="label">Use authority</div>
                  <div className="val" style={{ fontSize: 14 }}>
                    {asset.useAuthority ?? "Not recorded"}
                  </div>
                  <div className="muted-sm">Permission to use</div>
                </div>
                <div className="cell">
                  <div className="label">Agreements</div>
                  <div className="val">{asset.agreements.length}</div>
                  <div className="muted-sm">Recorded use agreements</div>
                </div>
              </div>

              {asset.ownershipEvidence ? (
                <div className="mt-1">
                  <div className="muted-sm">Ownership evidence</div>
                  <p style={{ margin: "2px 0 0" }}>{asset.ownershipEvidence}</p>
                </div>
              ) : null}
              {asset.notes ? <p className="muted">{asset.notes}</p> : null}

              {asset.agreements.length > 0 ? (
                <ul className="list tight mt-1">
                  {asset.agreements.map((agreement) => (
                    <li key={agreement.id}>
                      <div>
                        <span className="title">{agreement.counterparty}</span>
                        <div className="muted">
                          {agreement.terms ?? "No terms recorded"}
                          {agreement.startsOn ? ` · from ${shortDate(agreement.startsOn)}` : ""}
                          {agreement.endsOn ? ` · to ${shortDate(agreement.endsOn)}` : ""}
                        </div>
                      </div>
                      <Badge tone={agreement.status === "ACTIVE" ? "ok" : "outline"}>{label(agreement.status)}</Badge>
                    </li>
                  ))}
                </ul>
              ) : null}

              {canVerify && asset.verificationStatus !== "VERIFIED" ? (
                <Detail id={`verify-asset-${asset.id}`} summary="Record ownership verification">
                  <form action={verifyAssetAction}>
                    <input type="hidden" name="id" value={asset.id} />
                    <div className="form-grid two">
                      <div>
                        <label htmlFor={`assetStatus-${asset.id}`}>Decision</label>
                        <select id={`assetStatus-${asset.id}`} name="verificationStatus" defaultValue="VERIFIED">
                          <option value="VERIFIED">Verified</option>
                          <option value="DISPUTED">Disputed</option>
                          <option value="PENDING">Keep pending</option>
                        </select>
                      </div>
                      <div>
                        <label htmlFor={`assetNote-${asset.id}`}>Evidence</label>
                        <input id={`assetNote-${asset.id}`} name="note" maxLength={1000} />
                      </div>
                    </div>
                    <p className="muted">Ownership changes reset verification to pending. Only management may verify.</p>
                    <button className="btn small" type="submit" style={{ marginTop: 8 }}>
                      Save decision
                    </button>
                  </form>
                </Detail>
              ) : null}
            </div>
          ))}

          {canWriteAssets ? (
            <div className="card">
              <Detail id="record-asset" summary="Record an asset">
                <form action={addAssetAction}>
                  <div className="form-grid two">
                    <div>
                      <label htmlFor="assetName">Name</label>
                      <input id="assetName" name="name" required maxLength={120} />
                    </div>
                    <div>
                      <label htmlFor="assetCategory">Category</label>
                      <input id="assetCategory" name="category" required maxLength={60} placeholder="e.g. Land, pump, vehicle" />
                    </div>
                    <div>
                      <label htmlFor="assetIdentifier">Identifier</label>
                      <input id="assetIdentifier" name="identifier" maxLength={120} />
                    </div>
                    <div>
                      <label htmlFor="assetOwnerType">Reported ownership</label>
                      <select id="assetOwnerType" name="ownerType" defaultValue="UNKNOWN">
                        <option value="UNKNOWN">Unknown — pending verification</option>
                        <option value="COMPANY">Company</option>
                        <option value="INDIVIDUAL">Individual</option>
                        <option value="FAMILY">Family</option>
                        <option value="CHURCH">Church</option>
                        <option value="SHARED">Shared</option>
                        <option value="RENTAL">Rented</option>
                      </select>
                    </div>
                    <div>
                      <label htmlFor="assetOwnerName">Owner name</label>
                      <input id="assetOwnerName" name="ownerName" maxLength={160} />
                    </div>
                    <div>
                      <label htmlFor="assetCustodian">Custodian / operator</label>
                      <input id="assetCustodian" name="custodianName" maxLength={160} />
                    </div>
                    <div>
                      <label htmlFor="assetDivision">Division (optional)</label>
                      <select id="assetDivision" name="divisionId" defaultValue="">
                        <option value="">Organisation-wide</option>
                        {divisions.map((division) => (
                          <option key={division.id} value={division.id}>
                            {division.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <label htmlFor="assetAuthority">Use authority</label>
                  <input id="assetAuthority" name="useAuthority" maxLength={300} placeholder="Who authorised its use?" />
                  <label htmlFor="assetEvidence">Ownership evidence</label>
                  <textarea id="assetEvidence" name="ownershipEvidence" />
                  <label htmlFor="assetNotes">Notes</label>
                  <textarea id="assetNotes" name="notes" />
                  <button className="btn" type="submit" style={{ marginTop: 12 }}>
                    Save asset
                  </button>
                </form>
              </Detail>
            </div>
          ) : null}
        </div>
      </Section>

      <Section
        title="Daily reports"
        id="reports"
        hint="Filter by division, date, status, unit or author. Least-privilege scope is applied before filtering."
      >
        <form className="card" method="get" action="/records">
          <div className="form-grid two">
            <div>
              <label htmlFor="filterDivision">Division</label>
              <select id="filterDivision" name="divisionId" defaultValue={divisionId ?? ""}>
                <option value="">All divisions</option>
                {divisions.map((division) => (
                  <option key={division.id} value={division.id}>
                    {division.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="filterStatus">Status</label>
              <select id="filterStatus" name="status" defaultValue={status ?? ""}>
                <option value="">All statuses</option>
                <option value="SUBMITTED">Submitted</option>
                <option value="REVIEWED">Reviewed</option>
              </select>
            </div>
            <div>
              <label htmlFor="filterAuthor">Author</label>
              <select id="filterAuthor" name="authorId" defaultValue={authorId ?? ""}>
                <option value="">All authors</option>
                {authors.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="filterFrom">From</label>
              <input id="filterFrom" name="from" type="date" defaultValue={params.from ?? ""} />
            </div>
            <div>
              <label htmlFor="filterTo">To</label>
              <input id="filterTo" name="to" type="date" defaultValue={params.to ?? ""} />
            </div>
          </div>
          <div className="btn-row mt-2">
            <button className="btn" type="submit">
              Apply filters
            </button>
            <Link className="btn secondary" href="/records#reports">
              Clear
            </Link>
          </div>
        </form>

        <div className="stack">
          {reports.length === 0 ? (
            <div className="card">
              <EmptyState title="No report matches this view">Change the filters or record a daily report.</EmptyState>
            </div>
          ) : null}
          {reports.map((report) => (
            <div key={report.id} className="card">
              <div className="spread">
                <div>
                  <strong>{report.division.name}</strong>
                  <div className="muted">
                    {report.author.name} · {shortDate(report.reportDate)}
                    {report.location ? ` · ${report.location.name}` : ""}
                  </div>
                </div>
                <Badge tone={statusTone(report.status)}>{label(report.status)}</Badge>
              </div>
              {report.workCompleted ? <p>{report.workCompleted}</p> : null}
              {report.outstandingProblems ? (
                <p className="alert warn" style={{ margin: "8px 0" }}>
                  Unresolved: {report.outstandingProblems}
                </p>
              ) : null}
              {report.media.length > 0 ? (
                <div className="row">
                  {report.media.map((item) => (
                    <a key={item.id} className="badge" href={`/api/media/${item.id}`} target="_blank" rel="noreferrer">
                      Attachment
                    </a>
                  ))}
                </div>
              ) : null}
              {canReviewReports && report.status === "SUBMITTED" ? (
                <form action={reviewReportAction} style={{ marginTop: 8 }}>
                  <input type="hidden" name="id" value={report.id} />
                  <button className="btn small secondary" type="submit">
                    Mark reviewed
                  </button>
                </form>
              ) : null}
            </div>
          ))}
        </div>
      </Section>

      <Section title="Group stock" id="groups">
        <div className="card">
          {groups.length === 0 ? <p className="empty">No group stock recorded.</p> : null}
          <ul className="list tight">
            {groups.map((group) => (
              <li key={group.id}>
                <div>
                  <span className="title">{group.label}</span>
                  <div className="muted">
                    {label(group.species)} · {group.division.name}
                    {group.avgWeightKg ? ` · avg ${Number(group.avgWeightKg)} kg` : ""}
                  </div>
                </div>
                <div className="row">
                  <Badge tone="outline">{group.count} animals</Badge>
                  {group.availableForSale ? <Badge tone="ok">for sale</Badge> : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      </Section>

      {canReviewReports ? (
        <Section title="Audit trail" id="audit" hint="Every material change records actor, action, entity, division and time.">
          <div className="card scroll">
            {audit.length === 0 ? (
              <p className="empty">No audit event yet.</p>
            ) : (
              <table className="table responsive">
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Actor</th>
                    <th>Action</th>
                    <th>Record</th>
                  </tr>
                </thead>
                <tbody>
                  {audit.map((event) => (
                    <tr key={event.id}>
                      <td data-label="When">{event.createdAt.toISOString().slice(0, 16).replace("T", " ")}</td>
                      <td data-label="Actor">{event.actor?.name ?? "System"}</td>
                      <td data-label="Action">{event.action}</td>
                      <td data-label="Record">{event.entityType}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Section>
      ) : null}
    </AppShell>
  );
}
