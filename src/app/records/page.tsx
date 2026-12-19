import { AppShell } from "@/components/AppShell";
import { Notice } from "@/components/Notice";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import { listAssets } from "@/lib/services/assets";
import { listAnimalGroups } from "@/lib/services/animals";
import { listDailyReports } from "@/lib/services/reports";
import { prisma } from "@/lib/db";
import { addAssetAction, reviewReportAction, verifyAssetAction } from "@/app/actions";
import { label, shortDate } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function RecordsPage({
  searchParams
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const actor = await requirePageActor("ops:read");
  const { ok, error } = await searchParams;
  const canWriteAssets = hasCapability(actor, "asset:write");
  const canVerify = hasCapability(actor, "asset:verify");
  const canReviewReports = hasCapability(actor, "reports:read:all");

  const [divisions, assets, groups, reports] = await Promise.all([
    listDivisions(actor),
    listAssets(actor),
    listAnimalGroups(actor),
    listDailyReports(actor, { limit: 40 })
  ]);
  const audit = canReviewReports
    ? await prisma.auditEvent.findMany({
        where: actor.orgId ? { orgId: actor.orgId } : {},
        orderBy: { createdAt: "desc" },
        take: 30,
        include: { actor: { select: { name: true } } }
      })
    : [];

  return (
    <AppShell actor={actor} title="Records" subtitle="Ownership, daily reports and the audit trail.">
      <Notice ok={ok} error={error} />

      <h2>Assets and ownership</h2>
      <div className="card">
        {assets.length === 0 ? <p className="empty">No assets recorded.</p> : null}
        {assets.map((asset) => (
          <div key={asset.id} className="card" style={{ margin: "8px 0" }}>
            <div className="spread">
              <div>
                <strong>{asset.name}</strong>
                <div className="muted">
                  {label(asset.ownerType)}
                  {asset.ownerName ? ` · ${asset.ownerName}` : ""}
                  {asset.custodianName ? ` · custodian ${asset.custodianName}` : ""}
                </div>
                <div className="muted">
                  {asset.category}
                  {asset.division ? ` · ${asset.division.name}` : ""}
                </div>
              </div>
              <span
                className={
                  asset.verificationStatus === "VERIFIED"
                    ? "badge ok"
                    : asset.verificationStatus === "DISPUTED"
                      ? "badge red"
                      : "badge warn"
                }
              >
                {label(asset.verificationStatus)}
              </span>
            </div>
            {asset.ownershipEvidence ? <p className="muted">{asset.ownershipEvidence}</p> : null}
            {canVerify && asset.verificationStatus !== "VERIFIED" ? (
              <details>
                <summary>Record ownership verification</summary>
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
                  <button className="btn small" type="submit" style={{ marginTop: 8 }}>
                    Save decision
                  </button>
                </form>
              </details>
            ) : null}
          </div>
        ))}

        {canWriteAssets ? (
          <details>
            <summary>Record an asset</summary>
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
              <button className="btn" type="submit" style={{ marginTop: 12 }}>
                Save asset
              </button>
            </form>
          </details>
        ) : null}
      </div>

      <h2>Daily reports</h2>
      <div className="card">
        {reports.length === 0 ? <p className="empty">No reports yet.</p> : null}
        {reports.map((report) => (
          <div key={report.id} className="card" style={{ margin: "8px 0" }}>
            <div className="spread">
              <div>
                <strong>{report.division.name}</strong>
                <div className="muted">
                  {report.author?.name ?? "Unknown"} · {shortDate(report.reportDate)}
                </div>
              </div>
              <span className={report.status === "REVIEWED" ? "badge ok" : "badge warn"}>{label(report.status)}</span>
            </div>
            {report.workCompleted ? <p>{report.workCompleted}</p> : null}
            {report.outstandingProblems ? <p className="muted">Unresolved: {report.outstandingProblems}</p> : null}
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

      <h2>Group stock</h2>
      <div className="card">
        {groups.length === 0 ? <p className="empty">No group stock recorded.</p> : null}
        <ul className="list">
          {groups.map((group) => (
            <li key={group.id}>
              <div>
                <strong>{group.label}</strong>
                <div className="muted">
                  {label(group.species)} · {group.division.name}
                </div>
              </div>
              <span className="badge">{group.count}</span>
            </li>
          ))}
        </ul>
      </div>

      {canReviewReports ? (
        <>
          <h2>Audit trail</h2>
          <div className="card scroll">
            {audit.length === 0 ? <p className="empty">No audit events yet.</p> : null}
            {audit.length > 0 ? (
              <table className="table">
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
                      <td>{event.createdAt.toISOString().slice(0, 16).replace("T", " ")}</td>
                      <td>{event.actor?.name ?? "System"}</td>
                      <td>{event.action}</td>
                      <td>{event.entityType}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </div>
        </>
      ) : null}
    </AppShell>
  );
}
