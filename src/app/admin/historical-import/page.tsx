import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { ApiError } from "@/lib/errors";
import { label, shortDate } from "@/lib/format";
import { requirePageActor } from "@/lib/session";
import {
  approveHistoricalImportAction,
  executeHistoricalImportAction,
  previewHistoricalImportAction
} from "@/app/actions";
import {
  getHistoricalImportBatch,
  listHistoricalImportBatches,
  reconstructionSource
} from "@/lib/services/historical-import";

export const dynamic = "force-dynamic";

type SearchParams = { batch?: string; ok?: string; error?: string; accepted?: string; skipped?: string };

function notice(params: SearchParams): string | null {
  if (params.ok === "previewed") return "Preview created. Review the classification counts before approving.";
  if (params.ok === "reused") return "This exact package was already previewed; the existing batch is shown.";
  if (params.ok === "approved") return "Batch approved. Execution is a separate step and creates archive rows only.";
  if (params.ok === "executed") {
    return `Archive import complete: ${params.accepted ?? "0"} accepted, ${params.skipped ?? "0"} already present.`;
  }
  return null;
}

export default async function HistoricalImportPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const actor = await requirePageActor("user:manage");
  const params = await searchParams;
  const batches = await listHistoricalImportBatches(actor);

  let selected = null;
  let loadError: string | null = null;
  if (params.batch) {
    try {
      selected = await getHistoricalImportBatch(actor, params.batch);
    } catch (error) {
      loadError = error instanceof ApiError ? error.message : "The selected batch could not be loaded.";
    }
  }

  const success = notice(params);
  const counts = selected
    ? (selected.counts as { byClassification?: Record<string, number>; accepted?: number; skipped?: number })
    : null;
  const files = selected
    ? (selected.sourceFiles as Array<{ name: string; bytes: number; sha256: string }>)
    : [];

  return (
    <AppShell
      actor={actor}
      title="Historical import"
      subtitle="Preview, approve and archive reconstructed records without touching operational stock."
    >
      {params.error ? <div className="alert error">{params.error}</div> : null}
      {loadError ? <div className="alert error">{loadError}</div> : null}
      {success ? <div className="alert ok">{success}</div> : null}

      <div className="card">
        <h2>Preview a reconstruction package</h2>
        <p className="muted">
          Upload the 13 Phase 2 files (RECON_01 to RECON_12 and PHASE2_REPORT.md). The zip has 14
          entries including its folder; select the files themselves. The preview validates the
          19-column layout and requires all 79 records. It does not import anything.
        </p>
        <form action={previewHistoricalImportAction} encType="multipart/form-data">
          <label htmlFor="packageName">Package name</label>
          <input id="packageName" name="packageName" defaultValue="Recon.zip" maxLength={120} required />
          <label htmlFor="files">Reconstruction files</label>
          <input id="files" name="files" type="file" multiple required accept=".csv,.md" />
          <button className="btn" type="submit" style={{ marginTop: 12 }}>
            Preview package
          </button>
        </form>
      </div>

      {selected ? (
        <div className="card">
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <h2 style={{ margin: 0 }}>{selected.sourcePackage}</h2>
            <span className="badge">{label(selected.status)}</span>
          </div>
          <p className="muted">
            {selected.recordCount} records · created {shortDate(selected.createdAt)} by {selected.createdById}
            {selected.approvedAt ? ` · approved ${shortDate(selected.approvedAt)}` : ""}
            {selected.executedAt ? ` · executed ${shortDate(selected.executedAt)}` : ""}
          </p>
          <p className="muted" style={{ wordBreak: "break-all" }}>
            SHA-256: <code>{selected.sourceChecksum}</code>
          </p>

          <div className="stats">
            <div className="stat">
              <b>{selected.recordCount}</b>
              <span>Staged records</span>
            </div>
            <div className="stat">
              <b>{selected._count.records}</b>
              <span>Archive rows</span>
            </div>
            <div className="stat">
              <b>{counts?.accepted ?? 0}</b>
              <span>Accepted on execution</span>
            </div>
            <div className="stat">
              <b>{counts?.skipped ?? 0}</b>
              <span>Already present</span>
            </div>
          </div>

          <h3>Classification</h3>
          <ul className="list">
            {Object.entries(counts?.byClassification ?? {}).map(([name, count]) => (
              <li key={name}>
                <span>{label(name)}</span>
                <span className="badge">{count}</span>
              </li>
            ))}
          </ul>

          <h3>Source files</h3>
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr>
                  <th>File</th>
                  <th>Bytes</th>
                  <th>SHA-256</th>
                </tr>
              </thead>
              <tbody>
                {files.map((file) => (
                  <tr key={file.name}>
                    <td>{file.name}</td>
                    <td>{file.bytes}</td>
                    <td>
                      <code>{file.sha256.slice(0, 16)}…</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h3>Staged records</h3>
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Dataset</th>
                  <th>Type</th>
                  <th>Classification</th>
                  <th>Source row</th>
                  <th>Source</th>
                  <th>Confidence</th>
                  <th>Reconciliation</th>
                  <th>Redacted</th>
                  <th>Missing fields</th>
                </tr>
              </thead>
              <tbody>
                {selected.items.map((item) => {
                  const source = reconstructionSource(item);
                  const missing = Array.isArray(item.missingFields) ? item.missingFields.join(", ") : "";
                  return (
                    <tr key={item.id}>
                      <td>{item.reconId}</td>
                      <td>{item.dataset}</td>
                      <td>{source.record_type ?? item.recordType}</td>
                      <td>{label(item.classification)}</td>
                      <td>
                        {item.sourceFile ?? "—"} · {item.sourceRow ?? "—"}
                      </td>
                      <td>{label(item.sourceClass)}</td>
                      <td>{item.confidence}</td>
                      <td>{label(item.reconciliationStatus)}</td>
                      <td>{source._redacted ? "yes" : "no"}</td>
                      <td>{missing || "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div style={{ display: "flex", gap: 8, marginTop: 16, flexWrap: "wrap" }}>
            {selected.status === "PREVIEWED" ? (
              <form action={approveHistoricalImportAction}>
                <input type="hidden" name="batchId" value={selected.id} />
                <button className="btn" type="submit">
                  Approve batch
                </button>
              </form>
            ) : null}
            {selected.status === "APPROVED" ? (
              <form action={executeHistoricalImportAction}>
                <input type="hidden" name="batchId" value={selected.id} />
                <button className="btn" type="submit">
                  Execute archive import
                </button>
              </form>
            ) : null}
            {selected.status === "EXECUTED" ? (
              <span className="badge">Archive import complete — operational tables untouched</span>
            ) : null}
          </div>
        </div>
      ) : null}

      <h2>Batches</h2>
      <div className="card">
        <ul className="list">
          {batches.map((batch) => (
            <li key={batch.id}>
              <div>
                <strong>{batch.sourcePackage}</strong>
                <div className="muted">
                  {shortDate(batch.createdAt)} · {batch.recordCount} records · {batch._count.records} archive rows
                </div>
              </div>
              <div style={{ textAlign: "right" }}>
                <span className="badge">{label(batch.status)}</span>{" "}
                <Link href={`/admin/historical-import?batch=${batch.id}`}>Open</Link>
              </div>
            </li>
          ))}
          {batches.length === 0 ? <li className="muted">No import batch has been previewed yet.</li> : null}
        </ul>
      </div>

      <p className="muted">
        <Link href="/admin">Back to settings</Link>
      </p>
    </AppShell>
  );
}
