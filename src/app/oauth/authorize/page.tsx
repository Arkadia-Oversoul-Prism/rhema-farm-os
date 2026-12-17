import { redirect } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { currentActor } from "@/lib/session";
import { getAiClient } from "@/lib/services/ai";
import { aiAuthorizationFor } from "@/lib/ai/auth";
import { isReadOnly } from "@/lib/permissions";
import { ApiError } from "@/lib/errors";
import { ConsentForm } from "./ConsentForm";

export const dynamic = "force-dynamic";

type Search = Record<string, string | string[] | undefined>;

export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Search> }) {
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "string" && value) query.set(key, value);
  }
  const actor = await currentActor();
  if (!actor) redirect(`/login?callbackUrl=${encodeURIComponent(`/oauth/authorize?${query.toString()}`)}`);

  const clientId = typeof params.client_id === "string" ? params.client_id : "";
  const redirectUri = typeof params.redirect_uri === "string" ? params.redirect_uri : "";
  const responseType = typeof params.response_type === "string" ? params.response_type : "code";
  const codeChallenge = typeof params.code_challenge === "string" ? params.code_challenge : "";
  const codeChallengeMethod = typeof params.code_challenge_method === "string" ? params.code_challenge_method : "S256";
  const scope = typeof params.scope === "string" ? params.scope : "ai:data:read";
  const state = typeof params.state === "string" ? params.state : "";

  let error: string | null = null;
  let clientName = "";
  try {
    const client = await getAiClient(clientId);
    clientName = client.name;
    if (!redirectUri || !client.redirectUris.includes(redirectUri)) {
      error = "The redirect URI is not registered for this client.";
    } else if (responseType !== "code") {
      error = "Only the authorization code flow is supported.";
    } else if (codeChallengeMethod !== "S256" || !codeChallenge) {
      error = "A PKCE S256 code challenge is required.";
    }
  } catch (caught) {
    error = caught instanceof ApiError ? caught.message : "The AI client could not be verified.";
  }

  if (error) {
    return (
      <AppShell actor={actor} title="Connect an AI client" subtitle="The request could not be verified.">
        <div className="alert error">{error}</div>
      </AppShell>
    );
  }

  const authorization = await aiAuthorizationFor(actor.id, actor.orgId);
  const writeRequested = scope.split(/\s+/).includes("ai:data:write");
  const writeAllowed = !isReadOnly(actor) && Boolean(authorization?.scopes.includes("ai:data:write"));

  return (
    <AppShell actor={actor} title="Connect an AI client" subtitle="Review this request before you approve it.">
      <div className="card">
        <p>
          <strong>{clientName}</strong> wants to access Rhema Farm OS as <strong>{actor.name}</strong>.
        </p>
        <ul className="list">
          <li>
            <div>
              <strong>Read records</strong>
              <div className="muted">Only records your existing role and division permissions allow.</div>
            </div>
          </li>
          <li>
            <div>
              <strong>Write records</strong>
              <div className="muted">
                {writeAllowed
                  ? "Your account has an explicit ai:data:write grant. Writes still follow your existing role and division permissions."
                  : "This connection will be read-only. An administrator must grant ai:data:write separately."}
              </div>
            </div>
            <span className={`badge ${writeAllowed && writeRequested ? "" : "muted"}`}>
              {writeAllowed && writeRequested ? "requested" : "not granted"}
            </span>
          </li>
        </ul>
        {writeRequested && !writeAllowed ? (
          <div className="alert error">
            {isReadOnly(actor)
              ? "The EXECUTIVE role is read-only. It can never receive ai:data:write."
              : "Write access was requested but is not authorized for this account. Approving creates a read-only connection."}
          </div>
        ) : null}
        <p className="muted">
          The AI platform is never recorded as the actor. Every action is attributed to your authenticated account. You can
          revoke this connection at any time.
        </p>
        <ConsentForm
          clientId={clientId}
          redirectUri={redirectUri}
          codeChallenge={codeChallenge}
          state={state}
          scope={scope}
        />
      </div>
    </AppShell>
  );
}
