import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { Notice } from "@/components/Notice";
import { requirePageActor } from "@/lib/session";
import { listAiAuthorizations } from "@/lib/services/ai";
import { isReadOnly } from "@/lib/permissions";
import { grantAiAccessAction, revokeAiAccessAction, revokeAiConnectionAction } from "@/app/actions/ai";

export const dynamic = "force-dynamic";

export default async function AdminAiPage({
  searchParams
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const actor = await requirePageActor("user:manage");
  const { ok, error } = await searchParams;
  const users = await listAiAuthorizations(actor);

  return (
    <AppShell actor={actor} title="AI access" subtitle="Explicit, per-person AI data authorization.">
      <Notice
        ok={
          ok === "granted"
            ? "AI authorization updated."
            : ok === "revoked"
              ? "AI authorization revoked."
              : ok === "connection-revoked"
                ? "AI connection revoked."
                : ok
        }
        error={error}
      />
      <div className="alert error">
        The EXECUTIVE role is read-only. It can never receive ai:data:write, directly or indirectly.
      </div>
      <p className="muted">
        Connecting an AI client never changes a person&apos;s role. The grant below only permits AI-originated writes; the
        existing role, division and business rules still apply to every operation. <Link href="/admin">Back to settings</Link>
      </p>

      <div className="card">
        <div style={{ overflowX: "auto" }}>
          <table className="table">
            <thead>
              <tr>
                <th>Person</th>
                <th>Role</th>
                <th>AI grant</th>
                <th>Connections</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => {
                const grant = user.aiAuthorization;
                const readOnly = isReadOnly({
                  id: user.id,
                  name: user.name,
                  role: user.role,
                  canAccessRecipes: false,
                  canAccessFinance: false
                });
                const activeGrants = user.aiOAuthGrants.filter((connection) => !connection.revokedAt);
                return (
                  <tr key={user.id}>
                    <td>
                      <strong>{user.name}</strong>
                      <div className="muted">{user.email}</div>
                    </td>
                    <td>
                      {user.role}
                      {!user.isActive ? <div className="muted">inactive</div> : null}
                    </td>
                    <td>
                      {grant && !grant.revokedAt ? grant.scopes.join(", ") : <span className="muted">none</span>}
                      {grant?.note ? <div className="muted">{grant.note}</div> : null}
                    </td>
                    <td>
                      {activeGrants.length === 0 ? (
                        <span className="muted">none</span>
                      ) : (
                        activeGrants.map((connection) => (
                          <div key={connection.id} style={{ display: "grid", gap: 4 }}>
                            <span>
                              {connection.client.name} <span className="muted">({connection.scopes.join(", ")})</span>
                            </span>
                            <form action={revokeAiConnectionAction}>
                              <input type="hidden" name="grantId" value={connection.id} />
                              <button className="btn danger small" type="submit">
                                Revoke connection
                              </button>
                            </form>
                          </div>
                        ))
                      )}
                    </td>
                    <td>
                      {readOnly ? (
                        <span className="muted">Read-only role</span>
                      ) : !user.isActive ? (
                        <span className="muted">Inactive account</span>
                      ) : (
                        <div style={{ display: "grid", gap: 8 }}>
                          <form action={grantAiAccessAction}>
                            <input type="hidden" name="userId" value={user.id} />
                            <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                              <input
                                type="checkbox"
                                name="write"
                                defaultChecked={Boolean(grant && !grant.revokedAt && grant.scopes.includes("ai:data:write"))}
                              />
                              Grant ai:data:write
                            </label>
                            <input name="note" placeholder="Reason (optional)" maxLength={500} />
                            <button className="btn small" type="submit" style={{ marginTop: 6 }}>
                              Save grant
                            </button>
                          </form>
                          {grant && !grant.revokedAt ? (
                            <form action={revokeAiAccessAction}>
                              <input type="hidden" name="userId" value={user.id} />
                              <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
                                <input type="checkbox" name="revokeConnections" defaultChecked />
                                Also revoke AI connections
                              </label>
                              <button className="btn danger small" type="submit" style={{ marginTop: 6 }}>
                                Revoke
                              </button>
                            </form>
                          ) : null}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </AppShell>
  );
}
