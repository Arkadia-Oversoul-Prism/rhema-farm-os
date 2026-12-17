export const metadata = {
  title: "Rhema Farm OS — AI connections"
};

const tools = [
  ["rhema_whoami", "Resolve the authenticated human, organisation, client and scopes."],
  ["rhema_list_records", "Search approved records within the human's existing permissions."],
  ["rhema_get_record", "Retrieve one approved record by id."],
  ["rhema_validate_change", "Validate a proposed change without writing."],
  ["rhema_create_record", "Create one approved record; requires ai:data:write and the existing role capability."],
  ["rhema_update_record", "Update one approved record; requires ai:data:write and the existing role capability."],
  ["rhema_prepare_bulk_operation", "Validate a batch, build a preview and return a pending operation id and hash."],
  ["rhema_get_pending_operation", "Read the preview, counts, hash and confirmation state."],
  ["rhema_confirm_pending_operation", "Commit a human-confirmed operation; the server re-checks authorization and the preview hash."],
  ["rhema_cancel_pending_operation", "Cancel a pending operation."],
  ["rhema_get_operation_status", "Return status, result and audit evidence."],
  ["rhema_get_audit_evidence", "Read audit events when the human has audit:read."],
  ["rhema_inspect_import", "Inspect an uploaded workbook's sheets and headers."],
  ["rhema_prepare_import", "Map columns, validate rows and prepare a confirmed import."],
  ["rhema_import_status", "Return import counts, row outcomes, provenance and audit evidence."]
];

export default function AiConnectionsPage() {
  return (
    <main style={{ maxWidth: 820, margin: "0 auto", padding: "32px 20px", lineHeight: 1.55 }}>
      <h1>Rhema Farm OS — AI connections</h1>
      <p>
        Rhema Farm OS exposes a governed remote MCP endpoint. The authenticated human is always the actor. The AI platform is
        recorded only as the client/source.
      </p>

      <h2>Endpoints</h2>
      <ul>
        <li>
          MCP: <code>/api/mcp</code> (HTTPS, bearer access token)
        </li>
        <li>
          Authorization server metadata: <code>/.well-known/oauth-authorization-server</code>
        </li>
        <li>
          Protected resource metadata: <code>/.well-known/oauth-protected-resource</code>
        </li>
        <li>
          Authorization page: <code>/oauth/authorize</code> (sign in required)
        </li>
        <li>
          Token: <code>/api/oauth/token</code> · Register: <code>/api/oauth/register</code> · Revoke:{" "}
          <code>/api/oauth/revoke</code>
        </li>
      </ul>

      <h2>Connect a client</h2>
      <ol>
        <li>Add the MCP server URL <code>https://your-rhema-host/api/mcp</code> as a remote MCP server.</li>
        <li>The client discovers the authorization server metadata and registers a client with its HTTPS redirect URI.</li>
        <li>Sign in as yourself and approve the connection. Read access follows your existing role and division permissions.</li>
        <li>
          Writes require a separate, explicit <code>ai:data:write</code> grant from an administrator. The EXECUTIVE role can
          never receive it.
        </li>
      </ol>
      <p>
        Claude, ChatGPT and other compatible MCP clients use this same boundary. A client that cannot complete OAuth 2.1 with
        PKCE cannot connect.
      </p>

      <h2>Human confirmation</h2>
      <p>
        Bulk changes and Excel imports are prepared first. The response contains a pending operation id, a preview hash and a
        review URL. The human opens the review URL, inspects the before/after rows and confirms. The AI client then commits the
        same hash. Confirmation is one-time, expires, is bound to the human and cannot be transferred. An AI statement that the
        user approved is not confirmation.
      </p>

      <h2>Tools</h2>
      <table style={{ borderCollapse: "collapse", width: "100%" }}>
        <tbody>
          {tools.map(([name, description]) => (
            <tr key={name}>
              <td style={{ borderTop: "1px solid #e5e7eb", padding: "6px 8px", verticalAlign: "top" }}>
                <code>{name}</code>
              </td>
              <td style={{ borderTop: "1px solid #e5e7eb", padding: "6px 8px" }}>{description}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Security notes</h2>
      <ul>
        <li>No database credentials, SQL execution or privileged internal endpoints are exposed.</li>
        <li>Tokens are checked for issuer, audience, expiry, scopes, client, human and organisation.</li>
        <li>Every write is attributed to the human account and audited in the same transaction.</li>
        <li>Revoking an AI authorization stops future AI writes immediately; revoking the connection invalidates its tokens.</li>
      </ul>
    </main>
  );
}
