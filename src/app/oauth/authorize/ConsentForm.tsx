"use client";

import { useState } from "react";

type Props = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string;
  scope: string;
};

export function ConsentForm({ clientId, redirectUri, codeChallenge, state, scope }: Props) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(decision: "approve" | "deny") {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/oauth/authorize", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_id: clientId,
          redirect_uri: redirectUri,
          code_challenge: codeChallenge,
          state,
          scope,
          decision
        })
      });
      const body = await response.json();
      if (!response.ok) {
        setError(typeof body?.error === "string" ? body.error : "The request could not be completed.");
        setBusy(false);
        return;
      }
      window.location.assign(body.redirectTo);
    } catch {
      setError("The request could not be completed.");
      setBusy(false);
    }
  }

  return (
    <div>
      {error ? <div className="alert error">{error}</div> : null}
      <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
        <button className="btn" type="button" disabled={busy} onClick={() => submit("approve")}>
          Approve connection
        </button>
        <button className="btn secondary" type="button" disabled={busy} onClick={() => submit("deny")}>
          Deny
        </button>
      </div>
    </div>
  );
}
