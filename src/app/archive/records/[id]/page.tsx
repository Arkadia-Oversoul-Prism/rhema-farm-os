import Link from "next/link";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { requirePageActor } from "@/lib/session";
import { ApiError } from "@/lib/errors";
import { label, shortDate } from "@/lib/format";
import { RECON_COLUMNS, promotionStatus } from "@/lib/historical-import";
import { getArchiveRecord, reconstructionSource } from "@/lib/services/historical-import";

export const dynamic = "force-dynamic";

function dateTime(value: Date | string | null | undefined): string {
  if (!value) return "—";
  const date = typeof value === "string" ? new Date(value) : value;
  return date.toISOString().slice(0, 16).replace("T", " ");
}

function list(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function statusClass(status: string): string {
  if (status === "IMPORTABLE_AFTER_CONFIRMATION") return "badge warn";
  if (status === "CONFLICT_REQUIRES_HUMAN_REVIEW") return "badge red";
  if (status === "NOT_AN_OPERATIONAL_FACT") return "badge";
  return "badge";
}

export default async function ArchiveRecordPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePageActor("ops:read");
  const { id } = await params;
  const result = await getArchiveRecord(actor, id).catch((error) => {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  });
  if (!result) notFound();

  const { record, batch, audit, actorNames } = result;
  const source = reconstructionSource(record);
  const missing = list(record.missingFields);
  const conflicts = list(record.conflicts);
  const promotion = promotionStatus({ classification: record.classification });
  const related = [
    source.batch_ref_as_stated ? `Hatch/batch: ${source.batch_ref_as_stated}` : "",
    source.pond_ref ? `Pond: ${source.pond_ref}` : ""
  ].filter(Boolean);

  return (
    <AppShell
      actor={actor}
      title={`Archive record ${record.reconId}`}
      subtitle="Reconstructed evidence with its source, provenance and open questions."
    >
      <div className="row">
        <Link className="btn small secondary" href={`/archive?packageId=${batch.id}`}>
          Back to package
        </Link>
        <Link className="btn small secondary" href={`/archive?packageId=${batch.id}&dataset=${record.dataset}`}>
          Back to {label(record.dataset)}
        </Link>
      </div>

      <div className="alert ok">
        <strong>Reconstructed record — not an operational fact.</strong> This record is preserved
        for evidence and reconciliation. It is not verified stock, mortality, feeding, treatment,
        water-quality, sales or financial activity.
      </div>

      <h2>Identity and provenance</h2>
      <div className="card">
        <div className="spread">
          <div>
            <strong>{record.reconId}</strong>
            <div className="muted">
              {label(record.dataset)} · {record.recordType}
            </div>
          </div>
          <span className={statusClass(record.classification)}>{label(record.classification)}</span>
        </div>
        <div className="grid two" style={{ marginTop: 12 }}>
          <div>
            <div className="muted">Source file</div>
            <div>{record.sourceFile ?? "unknown"}</div>
          </div>
          <div>
            <div className="muted">Source row / line</div>
            <div>
              row {record.sourceRow ?? "—"} · line {record.sourceLine ?? "—"}
            </div>
          </div>
          <div>
            <div className="muted">Source row SHA-256</div>
            <div style={{ wordBreak: "break-all" }}>{record.sourceRowHash ?? "—"}</div>
          </div>
          <div>
            <div className="muted">Evidence type</div>
            <div>{label(record.sourceClass)}</div>
          </div>
          <div>
            <div className="muted">Confidence as supplied</div>
            <div>{record.confidence}</div>
          </div>
          <div>
            <div className="muted">Reconciliation status</div>
            <div>{label(record.reconciliationStatus)}</div>
          </div>
          <div>
            <div className="muted">Package</div>
            <div>{batch.sourcePackage}</div>
          </div>
          <div>
            <div className="muted">Package SHA-256</div>
            <div style={{ wordBreak: "break-all" }}>{batch.sourceChecksum}</div>
          </div>
          <div>
            <div className="muted">Imported</div>
            <div>
              {dateTime(record.importedAt)} by{" "}
              {record.importedById ? actorNames[record.importedById] ?? record.importedById : "—"}
            </div>
          </div>
          <div>
            <div className="muted">Archive batch</div>
            <div>
              {batch.status} · {batch.recordCount} source records
            </div>
          </div>
        </div>
        {source._redacted ? (
          <div className="alert error" style={{ marginTop: 12 }}>
            Personal financial details in this record were redacted before storage. The redaction is
            deliberate and is part of the archive record.
          </div>
        ) : null}
      </div>

      <h2>What still requires verification</h2>
      <div className="card">
        <div className="muted">Missing required information</div>
        {missing.length === 0 ? (
          <p className="empty">No derived missing fields.</p>
        ) : (
          <ul>
            {missing.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
        <div className="muted">Preserved conflicts</div>
        {conflicts.length === 0 ? (
          <p className="empty">No preserved conflicts.</p>
        ) : (
          <ul>
            {conflicts.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
        <div className="muted">Related entities stated in the source</div>
        {related.length === 0 ? (
          <p className="empty">No hatch or pond reference was stated.</p>
        ) : (
          <ul>
            {related.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
        <div className="muted">Promotion eligibility</div>
        <p>
          <span className="badge">{label(promotion)}</span>
        </p>
        <p className="muted">{record.potentialDestination ? `Potential destination: ${record.potentialDestination}` : "No operational destination is proposed."}</p>
        <p className="muted" style={{ marginBottom: 0 }}>
          No promotion button exists in this pass. Promotion is a future controlled capability that
          must require record-specific human review and an audit link to the operational record.
        </p>
      </div>

      <h2>Original source values</h2>
      <div className="card scroll">
        <table className="table">
          <thead>
            <tr>
              <th>Source column</th>
              <th>Original value</th>
            </tr>
          </thead>
          <tbody>
            {RECON_COLUMNS.map((column) => (
              <tr key={column}>
                <td>{column}</td>
                <td style={{ wordBreak: "break-word" }}>{source[column] || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Audit history</h2>
      <div className="card">
        {audit.length === 0 ? (
          <p className="empty">No audit events are associated with this archive batch.</p>
        ) : (
          <ul className="list">
            {audit.map((event) => (
              <li key={event.id}>
                <div>
                  <strong>{event.action}</strong>
                  <div className="muted">
                    {event.actor?.name ?? "system"} · {dateTime(event.createdAt)}
                  </div>
                  {event.context ? (
                    <details>
                      <summary>Context</summary>
                      <pre style={{ whiteSpace: "pre-wrap", fontSize: 12 }}>
                        {JSON.stringify(event.context, null, 2)}
                      </pre>
                    </details>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="muted">
        Source package imported {shortDate(batch.executedAt ?? batch.createdAt)}. The archive is
        read-only; no operational table was written by this record.
      </p>
    </AppShell>
  );
}
