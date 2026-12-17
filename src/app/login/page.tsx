import { redirect } from "next/navigation";
import { currentActor } from "@/lib/session";
import { loginAction } from "@/app/actions";

export default async function LoginPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string; callbackUrl?: string }>;
}) {
  const actor = await currentActor();
  if (actor) redirect("/");
  const { error, callbackUrl } = await searchParams;
  const target = callbackUrl && callbackUrl.startsWith("/") && !callbackUrl.startsWith("//") ? callbackUrl : "/";

  return (
    <main style={{ maxWidth: 420, paddingTop: 40 }}>
      <div className="brand" style={{ color: "#14532d", fontSize: 22 }}>
        Rhema Farm OS
        <small style={{ color: "#6b7280" }}>Daily operations for Rhema Farms</small>
      </div>

      <div className="card">
        <h1>Sign in</h1>
        <p className="sub">Use the account the business administrator created for you.</p>
        {error ? <div className="alert error">{error}</div> : null}

        <form action={loginAction}>
          <input type="hidden" name="callbackUrl" value={target} />
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="username" required />

          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="current-password" required />

          <button className="btn" type="submit" style={{ marginTop: 18, width: "100%" }}>
            Sign in
          </button>
        </form>
      </div>

      <p className="muted">
        Passwords are never sent over WhatsApp. Ask the administrator for a secure reset if you cannot sign in.
      </p>
    </main>
  );
}
