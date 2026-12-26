import { redirect } from "next/navigation";
import { currentActor } from "@/lib/session";
import { loginAction } from "@/app/actions";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const actor = await currentActor();
  if (actor) redirect("/");
  const { error } = await searchParams;

  return (
    <main className="login-shell">
      <section className="login-brand">
        <p className="eyebrow" style={{ color: "var(--brass-300)" }}>
          Rhema Farm OS
        </p>
        <h1>Every operation accounted for.</h1>
        <p>
          The operating system for a multi-division agricultural enterprise. Records, divisions, ownership and evidence
          in one place.
        </p>
        <ul className="promise-list">
          <li>Every record traceable to the person and time it was made.</li>
          <li>Current stock kept separate from historical balances.</li>
          <li>Finance and proprietary recipes restricted by role.</li>
          <li>Unknown stays unknown. Estimated stays estimated.</li>
        </ul>
      </section>

      <section className="card login-card">
        <h2>Sign in</h2>
        <p className="sub">Use the account the business administrator created for you.</p>
        {error ? <div className="alert error">{error}</div> : null}

        <form action={loginAction}>
          <label htmlFor="email">Email</label>
          <input id="email" name="email" type="email" autoComplete="username" required />

          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="current-password" required />

          <button className="btn wide" type="submit" style={{ marginTop: 18 }}>
            Sign in
          </button>
        </form>

        <p className="muted">
          Passwords are never sent over WhatsApp. Ask the administrator for a secure reset if you cannot sign in.
        </p>
      </section>
    </main>
  );
}
