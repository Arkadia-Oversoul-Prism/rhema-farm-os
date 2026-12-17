import { AppShell } from "@/components/AppShell";
import { Notice } from "@/components/Notice";
import { requirePageActor } from "@/lib/session";
import { getPendingOperation } from "@/lib/services/ai";
import { ApiError } from "@/lib/errors";
import { cancelAiOperationAction, confirmAiOperationAction } from "@/app/actions/ai";

export const dynamic = "force-dynamic";

type Preview = {
  summary?: Record<string, number>;
  rows?: Array<Record<string, unknown>>;
};

function value(value: unknown): string {
  if (value === undefined || value === null) return "—";
  const text = JSON.stringify(value);
  return text.length > 500 ? `${text.slice(0, 500)}…` : text;
}

export default async function PendingOperationPage({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const actor = await requirePageActor();
  const { id } = await params;
  const { ok, error } = await searchParams;

  let operation;
  try {
    operation = await getPendingOperation(actor, id);
  } catch (caught) {
    return (
      <AppShell actor={actor} title="Pending operation" subtitle="This operation cannot be reviewed.">
        <div className="alert error">{caught instanceof ApiError ? caught.message : "The operation was not found."}</div>
      </AppShell>
    );
  }

  const preview = (operation.preview ?? {}) as Preview;
  const rows = preview.rows ?? [];
  const canConfirm = operation.isOwner === true && operation.status === "PENDING" && operation.committedAt === null;

  return (
    <AppShell actor={actor} title="Pending operation" subtitle={operation.summary}>
      <Notice ok={ok === "confirmed" ? "Confirmed. Your AI client can now commit the operation." : ok === "cancelled" ? "Cancelled." : ok} error={error} />

      <div className="card">
        <p>
          <strong>Status:</strong> {operation.status}
        </p>
        <p>
          <strong>Preview hash:</strong> <code>{operation.previewHash}</code>
        </p>
        <p>
          <strong>Expires:</strong> {new Date(operation.expiresAt).toLocaleString()}
        </p>
        {operation.confirmedAt ? (
          <p>
            <strong>Confirmed:</strong> {new Date(operation.confirmedAt).toLocaleString()}
          </p>
        ) : null}
        <p className="muted">
          Confirming records your approval as the authenticated human. The AI client must then commit the same preview hash.
          Confirmation is one-time, expires, and cannot be transferred to another account.
        </p>
        {canConfirm ? (
          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <form action={confirmAiOperationAction}>
              <input type="hidden" name="id" value={operation.id} />
              <button className="btn" type="submit">
                Confirm this operation
              </button>
            </form>
            <form action={cancelAiOperationAction}>
              <input type="hidden" name="id" value={operation.id} />
              <button className="btn secondary" type="submit">
                Cancel
              </button>
            </form>
          </div>
        ) : null}
        {operation.status === "CONFIRMED" ? (
          <p className="alert ok">Confirmed. Ask your AI client to commit the operation before the confirmation expires.</p>
        ) : null}
        {operation.status === "COMMITTED" ? (
          <p className="alert ok">Committed. The audit record contains the before-and-after evidence.</p>
        ) : null}
      </div>

      <h2>Preview</h2>
      <div className="card">
        {preview.summary ? (
          <p className="muted">
            {preview.summary.create ?? 0} create · {preview.summary.update ?? 0} update · {preview.summary.skip ?? 0} skip ·{" "}
            {preview.summary.error ?? 0} error
          </p>
        ) : null}
        <div style={{ overflowX: "auto" }}>
          <table className="table">
            <thead>
              <tr>
                <th>#</th>
                <th>Status</th>
                <th>Entity</th>
                <th>Row</th>
                <th>Error</th>
                <th>Before / after</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr key={String(row.index ?? index)}>
                  <td>{String(row.index ?? index)}</td>
                  <td>{String(row.status ?? "")}</td>
                  <td>{String(row.entity ?? "")}</td>
                  <td>{row.rowNumber ? String(row.rowNumber) : "—"}</td>
                  <td>{row.error ? String(row.error) : "—"}</td>
                  <td>
                    <details>
                      <summary>Values</summary>
                      <div className="muted">
                        <div>before: {value(row.before)}</div>
                        <div>after: {value(row.after)}</div>
                        <div>values: {value(row.values)}</div>
                      </div>
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </AppShell>
  );
}
