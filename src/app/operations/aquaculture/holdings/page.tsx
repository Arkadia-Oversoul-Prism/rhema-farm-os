import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { Badge, EmptyState, Section } from "@/components/ui";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import { listHoldingsSnapshots } from "@/lib/services/aquaculture-holdings";
import { createHoldingsSnapshotAction, verifyHoldingsSnapshotAction } from "./actions";

export const dynamic = "force-dynamic";

function qty(value: unknown, status: string) {
  if (value === null || value === undefined) return "Unknown";
  const amount = typeof value === "object" && value !== null && "toString" in value ? Number(value.toString()) : Number(value);
  return `${amount.toLocaleString("en-NG")} ${status === "ESTIMATED" ? "(estimate)" : ""}`.trim();
}

export default async function AquacultureHoldingsPage({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const actor = await requirePageActor("ops:read");
  const params = await searchParams;
  const divisions = await listDivisions(actor);
  const division = divisions.find((item) => /fish|aqua/i.test(item.name)) ?? divisions[0];
  const snapshots = division ? await listHoldingsSnapshots(actor, division.id) : [];
  const canWrite = hasCapability(actor, "ops:write");\n  const canVerify = hasCapability(actor, "asset:verify");
  const sample = JSON.stringify([
    { "unitId": "rhema-aqua-pond-06", "state": "PRESENT", "cohortLabel": "Hatch 1.6", "stage": "FINGERLING", "quantity": 1000, "quantityStatus": "ESTIMATED", "notes": "Approximate count from field report." },
    { "unitId": "rhema-aqua-pond-01", "state": "EMPTY" }
  ], null, 2);

  return <AppShell actor={actor} eyebrow="Operations · Aquaculture" title="Holdings snapshots"
    subtitle="Dated pond-level holdings with explicit estimates, verification and source provenance."
    crumbs={[{ href: "/operations", label: "Operations" }, { href: "/operations/aquaculture", label: "Aquaculture" }, { label: "Holdings" }]}>
    {params.ok ? <div className="notice ok">{params.ok}</div> : null}
    {params.error ? <div className="notice error">{params.error}</div> : null}
    {snapshots.length === 0 ? <EmptyState title="No holdings snapshots">Create the first dated snapshot for this division.</EmptyState> : null}
    {snapshots.map((snapshot) => <Section key={snapshot.id} title={new Date(snapshot.asOf).toLocaleDateString("en-NG", { dateStyle: "long" })}
      hint={snapshot.division.name}>
      <p><Badge tone={snapshot.verification === "USER_CONFIRMED" ? "ok" : "warn"}>{snapshot.verification.replaceAll("_", " ")}</Badge>
        {" "}Source: {String((snapshot.source as { description?: string; file?: string; reportedBy?: string }).description ?? (snapshot.source as { file?: string }).file ?? "Source not specified")} · Reporter: {String((snapshot.source as { reportedBy?: string }).reportedBy ?? "Not recorded")}</p>
      <div className="table-wrap"><table><thead><tr><th>Unit</th><th>State</th><th>Cohort</th><th>Stage</th><th>Quantity</th><th>Sex composition</th><th>Notes</th></tr></thead><tbody>
      {snapshot.holdings.map((holding) => <tr key={holding.id}><td>{holding.unit.name}</td><td>{holding.state}</td><td>{holding.cohort?.label ?? "—"}</td><td>{holding.stage ?? "—"}</td><td>{qty(holding.quantity, holding.quantityStatus)}</td><td>{holding.sexComposition ? JSON.stringify(holding.sexComposition) : "—"}</td><td>{holding.notes ?? "—"}</td></tr>)}
      </tbody></table></div>
      <p className="muted">Recorded {new Date(snapshot.createdAt).toLocaleString("en-NG")} · {snapshot.verifiedBy?.name ? `Verified by ${snapshot.verifiedBy.name}` : "No verifier recorded"}</p>\n      {canVerify && snapshot.verification === "UNVERIFIED" ? <form action={verifyHoldingsSnapshotAction}><input type="hidden" name="snapshotId" value={snapshot.id} /><button className="btn small secondary" type="submit">Confirm this snapshot</button></form> : null}
    </Section>)}
    {canWrite ? <Section title="Record a new snapshot" hint="New snapshots start UNVERIFIED. Estimates remain estimates; only a separate verification workflow should change that status.">
      <form action={createHoldingsSnapshotAction} className="form-grid">
        <label>Division<select name="divisionId" required defaultValue={division?.id}>{divisions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>As-of date<input name="asOf" type="date" required defaultValue={new Date().toISOString().slice(0, 10)} /></label>
        <label>Source description<input name="sourceDescription" required placeholder="Field count sheet / site inspection" /></label>
        <label>Reported by<input name="reportedBy" placeholder="Name of reporter" /></label>
        <label>Source reference<input name="sourceReference" placeholder="File name or record reference" /></label>
        <label className="full">Pond placements (JSON)<textarea name="holdings" rows={12} required defaultValue={sample} /></label>
        <p className="muted full">Each item needs unitId and state. PRESENT items also need cohortLabel, quantity and quantityStatus (ESTIMATED or CONFIRMED). EMPTY items are stored as confirmed zero. UNKNOWN items must not include a quantity.</p>
        <button className="btn" type="submit">Save unverified snapshot</button>
      </form>
    </Section> : null}
    <p><Link href="/operations/aquaculture">← Back to aquaculture</Link></p>
  </AppShell>;
}
