import { AppShell } from "@/components/AppShell";
import { Notice } from "@/components/Notice";
import Link from "next/link";
import { requirePageActor } from "@/lib/session";
import { listDivisions, listLocations, listUsers } from "@/lib/services/organisation";
import { addDivisionAction, addLocationAction, addUserAction, grantAccessAction } from "@/app/actions";
import { label } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function AdminPage({
  searchParams
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const actor = await requirePageActor("user:manage");
  const { ok, error } = await searchParams;
  const [divisions, locations, users] = await Promise.all([listDivisions(actor), listLocations(actor), listUsers(actor)]);

  return (
    <AppShell actor={actor} title="Settings" subtitle="Divisions, locations, accounts and access.">
      <Notice ok={ok} error={error} />

      <div className="card">
        <strong>AI data access</strong>
        <p className="muted">
          Give an individual account an explicit, revocable ai:data:write grant. Roles never change. The EXECUTIVE role
          stays read-only.
        </p>
        <Link className="btn secondary" href="/admin/ai">
          Manage AI access
        </Link>
      </div>

      <h2>Divisions</h2>
      <div className="card">
        <ul className="list">
          {divisions.map((division) => (
            <li key={division.id}>
              <div>
                <strong>{division.name}</strong>
                <div className="muted">{division.code}</div>
              </div>
              <span className="badge">{division._count.locations} location(s)</span>
            </li>
          ))}
        </ul>
        <details>
          <summary>Add a division</summary>
          <form action={addDivisionAction}>
            <div className="form-grid two">
              <div>
                <label htmlFor="divisionName">Name</label>
                <input id="divisionName" name="name" required maxLength={80} />
              </div>
              <div>
                <label htmlFor="divisionCode">Code</label>
                <input id="divisionCode" name="code" required maxLength={20} />
              </div>
            </div>
            <label htmlFor="divisionDescription">Description</label>
            <input id="divisionDescription" name="description" maxLength={500} />
            <button className="btn" type="submit" style={{ marginTop: 12 }}>
              Save division
            </button>
          </form>
        </details>
      </div>

      <h2>Locations</h2>
      <div className="card">
        <ul className="list">
          {locations.map((location) => (
            <li key={location.id}>
              <div>
                <strong>{location.name}</strong>
                <div className="muted">{location.division.name}</div>
              </div>
              <span className="badge">{location.kind}</span>
            </li>
          ))}
        </ul>
        <details>
          <summary>Add a location</summary>
          <form action={addLocationAction}>
            <label htmlFor="locationDivision">Division</label>
            <select id="locationDivision" name="divisionId" required>
              {divisions.map((division) => (
                <option key={division.id} value={division.id}>
                  {division.name}
                </option>
              ))}
            </select>
            <div className="form-grid two">
              <div>
                <label htmlFor="locationName">Name</label>
                <input id="locationName" name="name" required maxLength={80} />
              </div>
              <div>
                <label htmlFor="locationKind">Kind</label>
                <input id="locationKind" name="kind" defaultValue="FARM" maxLength={40} />
              </div>
            </div>
            <button className="btn" type="submit" style={{ marginTop: 12 }}>
              Save location
            </button>
          </form>
        </details>
      </div>

      <h2>Accounts</h2>
      <div className="card">
        <ul className="list">
          {users.map((user) => (
            <li key={user.id}>
              <div>
                <strong>{user.name}</strong>
                <div className="muted">
                  {user.email} · {label(user.role)}
                </div>
                <div className="muted">
                  {user.divisionAccess.map((access) => `${access.division.name} (${label(access.level)})`).join(", ") ||
                    "No division access"}
                </div>
              </div>
              <div style={{ textAlign: "right" }}>
                {user.role === "EXECUTIVE" ? (
                  <span className="badge">read-only</span>
                ) : (
                  <>
                    {user.canAccessRecipes ? <span className="badge warn">recipes</span> : null}{" "}
                    {user.canAccessFinance ? <span className="badge warn">finance</span> : null}
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>

        <details>
          <summary>Create an account</summary>
          <form action={addUserAction}>
            <div className="form-grid two">
              <div>
                <label htmlFor="userName">Name</label>
                <input id="userName" name="name" required maxLength={80} />
              </div>
              <div>
                <label htmlFor="userEmail">Email</label>
                <input id="userEmail" name="email" type="email" required maxLength={160} />
              </div>
              <div>
                <label htmlFor="userPassword">Temporary password</label>
                <input id="userPassword" name="password" type="password" required minLength={12} autoComplete="new-password" />
              </div>
              <div>
                <label htmlFor="userRole">Role</label>
                <select id="userRole" name="role" defaultValue="OPERATIONS_MANAGER">
                  <option value="ADMIN">Business administrator</option>
                  <option value="EXECUTIVE">Executive (read-only)</option>
                  <option value="OPERATIONS_MANAGER">Operations manager</option>
                  <option value="MARKETING">Marketing and customer administration</option>
                </select>
              </div>
            </div>
            <label htmlFor="userDivisions">Division access</label>
            <select id="userDivisions" name="divisionIds" multiple size={Math.min(divisions.length || 1, 6)}>
              {divisions.map((division) => (
                <option key={division.id} value={division.id}>
                  {division.name}
                </option>
              ))}
            </select>
            <div className="row" style={{ marginTop: 10 }}>
              <label style={{ margin: 0 }}>
                <input type="checkbox" name="canAccessRecipes" style={{ width: "auto", marginRight: 6 }} /> Recipe access (non-executive roles)
              </label>
              <label style={{ margin: 0 }}>
                <input type="checkbox" name="canAccessFinance" style={{ width: "auto", marginRight: 6 }} /> Finance access (non-executive roles)
              </label>
            </div>
            <p className="muted" style={{ marginTop: 8 }}>
              The Executive role is read-only. Finance and recipe access cannot be granted to an Executive account.
            </p>
            <button className="btn" type="submit" style={{ marginTop: 12 }}>
              Create account
            </button>
          </form>
        </details>

        <details>
          <summary>Grant division access</summary>
          <form action={grantAccessAction}>
            <label htmlFor="accessUser">Account</label>
            <select id="accessUser" name="userId" required>
              {users.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.name}
                </option>
              ))}
            </select>
            <div className="form-grid two">
              <div>
                <label htmlFor="accessDivision">Division</label>
                <select id="accessDivision" name="divisionId" required>
                  {divisions.map((division) => (
                    <option key={division.id} value={division.id}>
                      {division.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="accessLevel">Level</label>
                <select id="accessLevel" name="level" defaultValue="WRITE">
                  <option value="READ">Read</option>
                  <option value="WRITE">Write</option>
                  <option value="MANAGE">Manage</option>
                </select>
              </div>
            </div>
            <button className="btn" type="submit" style={{ marginTop: 12 }}>
              Grant access
            </button>
          </form>
        </details>
      </div>
    </AppShell>
  );
}
