import Link from "next/link";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { Detail } from "@/components/Detail";
import { Notice } from "@/components/Notice";
import { Badge, EmptyState, Section } from "@/components/ui";
import { AquacultureForms, type AquaCohortOption } from "@/components/aquaculture/AquacultureForms";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { getUnitDetail, isActiveCycle, listInspections, listObservations } from "@/lib/services/aquaculture";
import { addIncidentEvidenceAction, resolveIncidentAction } from "@/app/actions";
import { ApiError } from "@/lib/errors";
import { label, shortDate } from "@/lib/format";

export const dynamic = "force-dynamic";

function shortDateTime(value: Date | string | null | undefined): string {
  if (!value) return "—";
  const date = typeof value === "string" ? new Date(value) : value;
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)}`;
}

export default async function AquacultureUnitPage({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const { id } = await params;
  const { ok, error } = await searchParams;
  const actor = await requirePageActor("ops:read");
  const canWrite = hasCapability(actor, "ops:write");

  const unit = await getUnitDetail(actor, id).catch((cause) => {
    if (cause instanceof ApiError && cause.status === 404) return null;
    throw cause;
  });
  if (!unit) notFound();

  const [inspections, observations] = await Promise.all([
    listInspections(actor, { unitId: unit.id, limit: 100 }),
    listObservations(actor, { unitId: unit.id, limit: 50 })
  ]);
  const lastInspectionByCohort = new Map<string, (typeof inspections)[number]>();
  for (const inspection of inspections) {
    if (inspection.cohortId && !lastInspectionByCohort.has(inspection.cohortId)) {
      lastInspectionByCohort.set(inspection.cohortId, inspection);
    }
  }

  const activeCycles = unit.cycles.filter(isActiveCycle);
  const historicalCycles = unit.cycles.filter((cycle) => !isActiveCycle(cycle));
  const activeFish = activeCycles.reduce(
    (total, cycle) => total + cycle.cohorts.reduce((sum, cohort) => sum + cohort.currentQuantity, 0),
    0
  );
  const openIncidents = unit.incidents.filter((incident) => incident.status !== "RESOLVED");

  const cohorts: AquaCohortOption[] = activeCycles.flatMap((cycle) =>
    cycle.cohorts.map((cohort) => ({
      id: cohort.id,
      label: cohort.label,
      currentQuantity: cohort.currentQuantity,
      unitId: unit.id,
      unitName: unit.name,
      cycleId: cycle.id,
      cycleName: cycle.name
    }))
  );
  const unitOption = {
    id: unit.id,
    name: unit.name,
    divisionId: unit.divisionId,
    activeCycles: activeCycles.map((cycle) => ({
      id: cycle.id,
      name: cycle.name,
      cohorts: cycle.cohorts.map((cohort) => ({
        id: cohort.id,
        label: cohort.label,
        currentQuantity: cohort.currentQuantity
      }))
    }))
  };
  const incidents = unit.incidents.map((incident) => ({
    id: incident.id,
    type: incident.type,
    status: incident.status,
    unitName: unit.name
  }));

  return (
    <AppShell
      actor={actor}
      eyebrow={`${label(unit.type)} · ${unit.division.name}`}
      title={unit.name}
      subtitle="One unit, its running and historical cycles, and the cohorts that make up current stock."
      crumbs={[
        { href: "/operations", label: "Operations" },
        { href: "/operations/aquaculture", label: "Aquaculture" },
        { label: unit.name }
      ]}
      actions={
        canWrite ? (
          <Link className="btn small" href="#unit-actions">
            Record for this unit
          </Link>
        ) : undefined
      }
    >
      <Notice ok={ok} error={error} />

      <div className="kpi-strip">
        <div className="kpi">
          <span className="label">Fish in active cycles</span>
          <span className="value">{activeFish.toLocaleString("en-NG")}</span>
          <span className="hint">Excludes historical balances</span>
        </div>
        <div className="kpi">
          <span className="label">Active cycles</span>
          <span className="value">{activeCycles.length}</span>
          <span className="hint">{cohorts.length} active cohort(s)</span>
        </div>
        <div className="kpi">
          <span className="label">Historical / planned</span>
          <span className="value">{historicalCycles.length}</span>
          <span className="hint">Kept visible, never current stock</span>
        </div>
        <div className="kpi">
          <span className="label">Open incidents</span>
          <span className="value">{openIncidents.length}</span>
          <span className="hint">Water, power, pump or disease</span>
        </div>
      </div>

      {unit.notes ? <p className="muted">{unit.notes}</p> : null}

      {openIncidents.length > 0 ? (
        <Section title="Open incidents" id="unit-incidents">
          <div className="stack">
            {openIncidents.map((incident) => (
              <div className="card" key={incident.id}>
                <div className="spread">
                  <div>
                    <strong>{label(incident.type)}</strong>
                    <div className="muted">
                      Started {shortDateTime(incident.startedAt)}
                      {incident.cohort ? ` · cohort ${incident.cohort.label}` : ""}
                    </div>
                  </div>
                  <Badge tone={incident.status === "OPEN" ? "danger" : "warn"}>{label(incident.status)}</Badge>
                </div>
                <p>{incident.description}</p>
                {incident.evidence.length > 0 ? (
                  <div className="row">
                    {incident.evidence.map((item) => (
                      <a key={item.id} className="badge" href={`/api/media/${item.id}`} target="_blank" rel="noreferrer">
                        Evidence
                      </a>
                    ))}
                  </div>
                ) : null}
                {canWrite ? (
                  <>
                    <Detail id={`unit-evidence-${incident.id}`} summary="Attach evidence">
                      <form action={addIncidentEvidenceAction} encType="multipart/form-data">
                        <input type="hidden" name="returnTo" value={`/operations/aquaculture/units/${unit.id}`} />
                        <input type="hidden" name="id" value={incident.id} />
                        <label htmlFor={`unit-evidence-file-${incident.id}`}>Photograph or PDF</label>
                        <input
                          id={`unit-evidence-file-${incident.id}`}
                          name="file"
                          type="file"
                          accept="image/jpeg,image/png,image/webp,application/pdf"
                        />
                        <button className="btn secondary small" type="submit" style={{ marginTop: 8 }}>
                          Upload evidence
                        </button>
                      </form>
                    </Detail>
                    <Detail id={`unit-resolve-${incident.id}`} summary="Mark resolved">
                      <form action={resolveIncidentAction}>
                        <input type="hidden" name="returnTo" value={`/operations/aquaculture/units/${unit.id}`} />
                        <input type="hidden" name="id" value={incident.id} />
                        <input type="hidden" name="status" value="RESOLVED" />
                        <label htmlFor={`unit-resolution-${incident.id}`}>What was done</label>
                        <input id={`unit-resolution-${incident.id}`} name="resolutionNotes" required maxLength={2000} />
                        <button className="btn" type="submit" style={{ marginTop: 8 }}>
                          Mark resolved
                        </button>
                      </form>
                    </Detail>
                  </>
                ) : null}
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      <Section title="Running cycles" hint="Only these cohorts are current stock.">
        {activeCycles.length === 0 ? (
          <EmptyState title="No running cycle">
            {historicalCycles.length > 0
              ? "This unit has historical or planned cycles only. Their balances are not current stock."
              : "Start a cycle and a cohort to begin operating this unit."}
          </EmptyState>
        ) : (
          <div className="stack">
            {activeCycles.map((cycle) => (
              <div className="card" key={cycle.id}>
                <div className="spread">
                  <div>
                    <strong>{cycle.name}</strong>
                    <div className="muted">
                      {cycle.species} · started {shortDate(cycle.startedAt)}
                      {cycle.broodstockRef ? ` · broodstock ${cycle.broodstockRef}` : ""}
                    </div>
                  </div>
                  <Badge tone="ok">active</Badge>
                </div>
                {cycle.cohorts.length === 0 ? (
                  <p className="empty">No cohort recorded in this cycle.</p>
                ) : (
                  <ul className="record-list mt-2">
                    {cycle.cohorts.map((cohort) => {
                      const last = lastInspectionByCohort.get(cohort.id);
                      return (
                        <li key={cohort.id}>
                          <Link className="record" href={`/operations/aquaculture/cohorts/${cohort.id}`}>
                            <div className="record-top">
                              <div>
                                <div className="record-title">{cohort.label}</div>
                                <div className="record-sub">
                                  {label(cohort.stage)} · {cohort.currentQuantity} of {cohort.quantity} remaining
                                </div>
                              </div>
                              {last ? (
                                <Badge tone={last.mortalityCount > 0 ? "danger" : "ok"}>
                                  {last.mortalityCount > 0 ? `${last.mortalityCount} dead at inspection` : "zero mortality"}
                                </Badge>
                              ) : (
                                <Badge tone="warn">no documented inspection</Badge>
                              )}
                            </div>
                            <div className="record-meta">
                              <span>Stocked {shortDate(cohort.stockedAt)}</span>
                              {cohort.avgWeightG ? <span>avg {Number(cohort.avgWeightG)} g</span> : null}
                            </div>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}
      </Section>

      {historicalCycles.length > 0 ? (
        <Section title="Historical and planned cycles" hint="Kept for the record. Never added to current stock.">
          <div className="stack">
            {historicalCycles.map((cycle) => (
              <div className="card" key={cycle.id}>
                <div className="spread">
                  <div>
                    <strong>{cycle.name}</strong>
                    <div className="muted">
                      {label(cycle.status)} · {cycle.species} · started {shortDate(cycle.startedAt)}
                      {cycle.endedAt ? ` · ended ${shortDate(cycle.endedAt)}` : ""}
                    </div>
                  </div>
                  <Badge tone="outline">{label(cycle.status)}</Badge>
                </div>
                {cycle.cohorts.length === 0 ? (
                  <p className="empty">No cohort recorded for this cycle.</p>
                ) : (
                  <ul className="list tight">
                    {cycle.cohorts.map((cohort) => (
                      <li key={cohort.id}>
                        <div>
                          <span className="title">{cohort.label}</span>
                          <div className="muted">
                            {label(cohort.stage)} · historical balance {cohort.currentQuantity} (original {cohort.quantity})
                          </div>
                        </div>
                        <Badge tone="outline">not current stock</Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      <Section title="Recent observations" action={<Link href={`/operations/aquaculture#incidents`}>All incidents →</Link>}>
        <div className="card">
          {observations.length === 0 ? (
            <p className="empty">No observation recorded for this unit.</p>
          ) : (
            <ul className="list tight">
              {observations.slice(0, 8).map((observation) => (
                <li key={observation.id}>
                  <div>
                    <span className="title">{label(observation.kind)}</span>
                    <div className="muted">
                      {shortDateTime(observation.observedAt)}
                      {observation.cohort ? ` · ${observation.cohort.label}` : ""}
                      {observation.waterTempC ? ` · ${Number(observation.waterTempC)} °C` : ""}
                      {observation.ph ? ` · pH ${Number(observation.ph)}` : ""}
                    </div>
                  </div>
                  <div className="row">
                    {observation.pumpRunning !== null ? (
                      <Badge tone={observation.pumpRunning ? "ok" : "danger"}>
                        pump {observation.pumpRunning ? "yes" : "no"}
                      </Badge>
                    ) : null}
                    {observation.powerAvailable !== null ? (
                      <Badge tone={observation.powerAvailable ? "ok" : "danger"}>
                        power {observation.powerAvailable ? "yes" : "no"}
                      </Badge>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Section>

      {canWrite ? (
        <Section title="Record for this unit" id="unit-actions">
          <AquacultureForms
            units={[unitOption]}
            cohorts={cohorts}
            incidents={incidents}
            canWrite={canWrite}
            returnTo={`/operations/aquaculture/units/${unit.id}`}
            fixedUnit={{ id: unit.id, name: unit.name }}
            showSetup
          />
        </Section>
      ) : null}
    </AppShell>
  );
}
