import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { Detail } from "@/components/Detail";
import { Notice } from "@/components/Notice";
import { Badge, EmptyState, Section, Stat } from "@/components/ui";
import { AquacultureForms, type AquaCohortOption, type AquaUnitOption } from "@/components/aquaculture/AquacultureForms";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import {
  isActiveCycle,
  listFeedingEvents,
  listIncidents,
  listInspections,
  listObservations,
  listRecounts,
  listTreatments,
  listUnits,
  summariseFeedingByDay,
  summariseAquacultureUnits
} from "@/lib/services/aquaculture";
import { listHistoricalReconstructionRecords, reconstructionSource } from "@/lib/services/historical-import";
import { addIncidentEvidenceAction, resolveIncidentAction } from "@/app/actions";
import { label, shortDate } from "@/lib/format";

export const dynamic = "force-dynamic";

function shortDateTime(value: Date | string | null | undefined): string {
  if (!value) return "—";
  const date = typeof value === "string" ? new Date(value) : value;
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)}`;
}

export default async function AquaculturePage({
  searchParams
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const actor = await requirePageActor("ops:read");
  const { ok, error } = await searchParams;
  const divisions = await listDivisions(actor);
  const division = divisions.find((item) => /fish|aqua/i.test(item.name)) ?? divisions[0];
  const canWrite = hasCapability(actor, "ops:write");
  const historyFilter = division ? { divisionId: division.id } : {};

  const [rawUnits, incidents, recounts, inspections, feedingEvents, treatments, observations, historicalRecords] =
    await Promise.all([
      listUnits(actor, division?.id, { includeHistorical: true }),
      listIncidents(actor),
      listRecounts(actor, { ...historyFilter, limit: 50 }),
      listInspections(actor, { ...historyFilter, limit: 50 }),
      listFeedingEvents(actor, { ...historyFilter, limit: 100 }),
      listTreatments(actor, { ...historyFilter, limit: 50 }),
      listObservations(actor, { ...historyFilter, limit: 100 }),
      listHistoricalReconstructionRecords(actor, { limit: 12 })
    ]);

  const units = rawUnits.map((unit) => {
    const activeCycles = unit.cycles.filter(isActiveCycle);
    const historicalCycles = unit.cycles.filter((cycle) => !isActiveCycle(cycle));
    return { ...unit, activeCycles, historicalCycles };
  });
  const summary = summariseAquacultureUnits(units);
  const openIncidents = incidents.filter((incident) => incident.status !== "RESOLVED");
  const feedTotals = summariseFeedingByDay(feedingEvents).slice(0, 8);
  const feedMax = Math.max(...feedTotals.map((total) => total.quantity), 1);
  const lastInspectionByCohort = new Map<string, (typeof inspections)[number]>();
  for (const inspection of inspections) {
    if (inspection.cohortId && !lastInspectionByCohort.has(inspection.cohortId)) {
      lastInspectionByCohort.set(inspection.cohortId, inspection);
    }
  }

  const unitOptions: AquaUnitOption[] = units.map((unit) => ({
    id: unit.id,
    name: unit.name,
    divisionId: unit.divisionId,
    activeCycles: unit.activeCycles.map((cycle) => ({
      id: cycle.id,
      name: cycle.name,
      cohorts: cycle.cohorts.map((cohort) => ({
        id: cohort.id,
        label: cohort.label,
        currentQuantity: cohort.currentQuantity
      }))
    }))
  }));
  const cohortOptions: AquaCohortOption[] = units.flatMap((unit) =>
    unit.activeCycles.flatMap((cycle) =>
      cycle.cohorts.map((cohort) => ({
        id: cohort.id,
        label: cohort.label,
        currentQuantity: cohort.currentQuantity,
        unitId: unit.id,
        unitName: unit.name,
        cycleId: cycle.id,
        cycleName: cycle.name
      }))
    )
  );
  const incidentOptions = incidents.map((incident) => ({
    id: incident.id,
    type: incident.type,
    status: incident.status,
    unitName: incident.unit.name
  }));

  const waterReadings = observations.filter((observation) => observation.kind === "WATER_CHECK");
  const temperatures = waterReadings.map((observation) => observation.waterTempC).filter((value): value is NonNullable<typeof value> => value !== null);
  const tempAverage =
    temperatures.length > 0
      ? temperatures.reduce((total, value) => total + Number(value), 0) / temperatures.length
      : null;

  return (
    <AppShell
      actor={actor}
      eyebrow="Operations · Aquaculture"
      title="Aquaculture"
      subtitle="Units, cycles, cohorts, recounts, inspections, feeding, treatments and incidents."
      crumbs={[{ href: "/operations", label: "Operations" }, { label: "Aquaculture" }]}
      actions={
        <>
          <Link className="btn small secondary" href="/operations/aquaculture/holdings">Holdings snapshots</Link>
          {canWrite ? (
            <Link className="btn small" href="#actions">Field actions</Link>
          ) : null}
        </>
      }
    >
      <Notice ok={ok} error={error} />

      <div className="kpi-strip">
        <div className="kpi">
          <span className="label">Units</span>
          <span className="value">{units.length}</span>
          <span className="hint">{summary.activeCycles} active cycle(s)</span>
        </div>
        <div className="kpi">
          <span className="label">Fish in active cycles</span>
          <span className="value">{summary.activeFish.toLocaleString("en-NG")}</span>
          <span className="hint">Current stock only</span>
        </div>
        <div className="kpi">
          <span className="label">Open incidents</span>
          <span className="value">{openIncidents.length}</span>
          <span className="hint">Water, power, pump or disease</span>
        </div>
        <div className="kpi">
          <span className="label">Historical cohorts</span>
          <span className="value">{summary.historicalCohorts}</span>
          <span className="hint">Shown separately, never current stock</span>
        </div>
      </div>

      <div className="notice-band">
        <span className="ico" aria-hidden="true">◈</span>
        <div>
          <strong>Current stock is not historical balance.</strong> Only cohorts inside a running cycle count towards
          the active fish total. Completed, aborted, planned and historical cycles keep their balances visible in the
          unit record, excluded from current stock.
        </div>
      </div>

      <Section title="Unresolved incidents" id="incidents" hint="An incident keeps its evidence after resolution.">
        {openIncidents.length === 0 ? (
          <div className="card">
            <p className="empty">No open water, power or equipment incident.</p>
          </div>
        ) : (
          <div className="stack">
            {openIncidents.map((incident) => (
              <div className="card" key={incident.id}>
                <div className="spread">
                  <div>
                    <strong>{label(incident.type)}</strong>
                    <div className="muted">
                      {incident.unit.name} · started {shortDateTime(incident.startedAt)}
                      {incident.cohort ? ` · ${incident.cohort.label}` : ""}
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
                    <Detail id={`evidence-${incident.id}`} summary="Attach evidence">
                      <form action={addIncidentEvidenceAction} encType="multipart/form-data">
                        <input type="hidden" name="returnTo" value="/operations/aquaculture" />
                        <input type="hidden" name="id" value={incident.id} />
                        <label htmlFor={`evidence-file-${incident.id}`}>Photograph or PDF</label>
                        <input
                          id={`evidence-file-${incident.id}`}
                          name="file"
                          type="file"
                          accept="image/jpeg,image/png,image/webp,application/pdf"
                        />
                        <button className="btn secondary small" type="submit" style={{ marginTop: 8 }}>
                          Upload evidence
                        </button>
                      </form>
                    </Detail>
                    <Detail id={`resolve-${incident.id}`} summary="Mark resolved">
                      <form action={resolveIncidentAction}>
                        <input type="hidden" name="returnTo" value="/operations/aquaculture" />
                        <input type="hidden" name="id" value={incident.id} />
                        <input type="hidden" name="status" value="RESOLVED" />
                        <label htmlFor={`resolution-${incident.id}`}>What was done</label>
                        <input id={`resolution-${incident.id}`} name="resolutionNotes" required maxLength={2000} />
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
        )}
      </Section>

      <Section title="Units and cohorts" id="units" hint="Open a unit for its full cycle and cohort record.">
        {units.length === 0 ? (
          <EmptyState title="No tank or pond recorded">Add a unit, then start a cycle and a cohort.</EmptyState>
        ) : (
          <div className="grid two">
            {units.map((unit) => {
              const activeFish = unit.activeCycles.reduce(
                (total, cycle) => total + cycle.cohorts.reduce((sum, cohort) => sum + cohort.currentQuantity, 0),
                0
              );
              const unitIncidents = openIncidents.filter((incident) => incident.unit.id === unit.id);
              return (
                <div className="card" key={unit.id}>
                  <div className="spread">
                    <div>
                      <div className="muted-sm">{label(unit.type)}</div>
                      <strong style={{ fontSize: 17 }}>{unit.name}</strong>
                      <div className="muted">
                        {unit.division.name}
                        {unit.capacity ? ` · capacity ${unit.capacity}` : ""}
                      </div>
                    </div>
                    <Badge tone={unitIncidents.length > 0 ? "danger" : unit.activeCycles.length > 0 ? "ok" : "outline"}>
                      {unitIncidents.length > 0
                        ? `${unitIncidents.length} incident(s)`
                        : unit.activeCycles.length > 0
                          ? "Active"
                          : "No active cycle"}
                    </Badge>
                  </div>

                  <div className="status-strip mt-2">
                    <div className="cell">
                      <div className="label">Fish</div>
                      <div className="val">{activeFish.toLocaleString("en-NG")}</div>
                    </div>
                    <div className="cell">
                      <div className="label">Active</div>
                      <div className="val">{unit.activeCycles.length}</div>
                    </div>
                    <div className="cell">
                      <div className="label">Historical</div>
                      <div className="val">{unit.historicalCycles.length}</div>
                    </div>
                    <div className="cell">
                      <div className="label">Cohorts</div>
                      <div className="val">{unit.activeCycles.reduce((total, cycle) => total + cycle.cohorts.length, 0)}</div>
                    </div>
                  </div>

                  {unit.activeCycles.length > 0 ? (
                    <div className="muted-sm mt-2">Active cycle: {unit.activeCycles.map((cycle) => cycle.name).join(" · ")}</div>
                  ) : null}

                  {unit.historicalCycles.length > 0 ? (
                    <Detail
                      id={`unit-history-${unit.id}`}
                      summary={`Historical / planned cycles (${unit.historicalCycles.length})`}
                    >
                      <div className="muted-sm">Historical and planned cycles are not current stock.</div>
                      <ul className="list tight">
                        {unit.historicalCycles.map((cycle) => (
                          <li key={cycle.id}>
                            <div>
                              <span className="title">{cycle.name}</span>
                              <div className="muted">
                                {label(cycle.status)}
                                {cycle.cohorts.length === 0
                                  ? " · No cohort recorded"
                                  : ` · ${cycle.cohorts
                                      .map((cohort) => `${cohort.label} · historical balance ${cohort.currentQuantity}`)
                                      .join(" · ")}`}
                              </div>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </Detail>
                  ) : null}

                  {unit.activeCycles.length > 0 ? (
                    <div className="row mt-2">
                      {unit.activeCycles.flatMap((cycle) =>
                        cycle.cohorts.map((cohort) => {
                          const last = lastInspectionByCohort.get(cohort.id);
                          return (
                            <Link key={cohort.id} className="chip" href={`/operations/aquaculture/cohorts/${cohort.id}`}>
                              <span>{cohort.label}</span>
                              <span className="code">{cohort.currentQuantity} fish</span>
                              {last ? (
                                <span className="dot" style={{ background: last.mortalityCount > 0 ? "var(--danger)" : "var(--ok)" }} />
                              ) : (
                                <span className="dot warn" />
                              )}
                            </Link>
                          );
                        })
                      )}
                    </div>
                  ) : (
                    <p className="empty">
                      {unit.historicalCycles.length > 0
                        ? `No active cycle. ${unit.historicalCycles.length} historical or planned cycle(s), kept separate from current stock.`
                        : "No cycle recorded for this unit."}
                    </p>
                  )}

                  <div className="row mt-2">
                    <Link className="btn small secondary" href={`/operations/aquaculture/units/${unit.id}`}>
                      Open unit record
                    </Link>
                    {unit.incidents.length > 0 ? <Badge tone="danger">{unit.incidents.length} open</Badge> : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Section>

      <Section title="History" id="history" hint="Recorded events, separate from current stock.">
        <div className="grid two">
          <div className="card">
            <div className="between">
              <h3 className="mt-0">Feeding</h3>
              <span className="muted-sm">{feedingEvents.length} event(s)</span>
            </div>
            {feedTotals.length > 0 ? (
              <div className="stack mt-1">
                {feedTotals.map((total) => (
                  <div key={`${total.date}-${total.unit}`}>
                    <div className="between">
                      <span className="muted-sm">{total.date}</span>
                      <span className="numeric">
                        {total.quantity} {total.unit}
                      </span>
                    </div>
                    <div className="bar-track">
                      <div className="bar-fill" style={{ width: `${Math.max((total.quantity / feedMax) * 100, 2)}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="empty">No feeding event recorded.</p>
            )}
            {feedingEvents.slice(0, 6).map((event) => (
              <div className="between mt-1" key={event.id}>
                <span className="muted-sm">
                  {shortDateTime(event.fedAt)} · {event.unit.name}
                  {event.cohort ? ` / ${event.cohort.label}` : ""} · {event.feedType}
                </span>
                <Badge tone={event.status === "NOT_FED" ? "danger" : event.status === "PARTIAL" ? "warn" : "ok"}>
                  {Number(event.quantity)} {event.quantityUnit}
                </Badge>
              </div>
            ))}
          </div>

          <div className="card">
            <div className="between">
              <h3 className="mt-0">Inspections</h3>
              <span className="muted-sm">{inspections.length} recorded</span>
            </div>
            {inspections.length === 0 ? (
              <p className="empty">No documented inspection.</p>
            ) : (
              <ul className="list tight">
                {inspections.slice(0, 6).map((inspection) => (
                  <li key={inspection.id}>
                    <div>
                      <span className="title">
                        {inspection.unit.name}
                        {inspection.cohort ? ` — ${inspection.cohort.label}` : " — whole unit"}
                      </span>
                      <div className="muted">{shortDateTime(inspection.inspectedAt)}</div>
                    </div>
                    <Badge tone={inspection.mortalityCount > 0 ? "danger" : "ok"}>
                      {inspection.mortalityCount > 0 ? `${inspection.mortalityCount} dead` : "zero mortality"}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="card">
            <div className="between">
              <h3 className="mt-0">Recounts</h3>
              <span className="muted-sm">{recounts.length} recorded</span>
            </div>
            {recounts.length === 0 ? (
              <p className="empty">No recount recorded.</p>
            ) : (
              <ul className="list tight">
                {recounts.slice(0, 6).map((recount) => (
                  <li key={recount.id}>
                    <div>
                      <span className="title">
                        {recount.cohort.cycle.unit.name} — {recount.cohort.label}
                      </span>
                      <div className="muted">
                        {recount.previousQuantity} → {recount.resultingQuantity} ({recount.difference >= 0 ? "+" : ""}
                        {recount.difference})
                      </div>
                    </div>
                    <Badge tone={recount.method === "VERIFIED_COUNT" ? "ok" : "warn"}>{label(recount.method)}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="card">
            <div className="between">
              <h3 className="mt-0">Treatments</h3>
              <span className="muted-sm">{treatments.length} recorded</span>
            </div>
            {treatments.length === 0 ? (
              <p className="empty">No treatment recorded.</p>
            ) : (
              <ul className="list tight">
                {treatments.slice(0, 6).map((treatment) => (
                  <li key={treatment.id}>
                    <div>
                      <span className="title">{treatment.name}</span>
                      <div className="muted">
                        {treatment.unit.name} · {shortDateTime(treatment.startedAt)}
                        {treatment.doseAmount ? ` · ${Number(treatment.doseAmount)} ${treatment.doseUnit ?? ""}` : ""}
                      </div>
                    </div>
                    <Badge tone={treatment.withdrawalUntil ? "warn" : "info"}>
                      {treatment.withdrawalUntil ? `withdraw to ${shortDate(treatment.withdrawalUntil)}` : "recorded"}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="card">
          <div className="between">
            <h3 className="mt-0">Water and pump observations</h3>
            <span className="muted-sm">{waterReadings.length} recorded</span>
          </div>
          {waterReadings.length === 0 ? (
            <p className="empty">No water or pump observation recorded.</p>
          ) : (
            <>
              {temperatures.length >= 3 && tempAverage !== null ? (
                <p className="muted">
                  Average recorded water temperature across {temperatures.length} readings:{" "}
                  <strong>{tempAverage.toFixed(1)} °C</strong>. Shown only because enough readings exist.
                </p>
              ) : (
                <p className="muted">Not enough recorded readings to show a trend. No trend is invented.</p>
              )}
              <ul className="list tight">
                {waterReadings.slice(0, 8).map((observation) => (
                  <li key={observation.id}>
                    <div>
                      <span className="title">{observation.unit.name}</span>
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
            </>
          )}
        </div>
      </Section>

      {historicalRecords.length > 0 ? (
        <Section
          title="Historical reconstruction"
          action={<Link href="/archive">Open the archive →</Link>}
          hint="Reconstructed Phase 2 records archived for reference. Not operational stock."
        >
          <div className="card">
            <ul className="list tight">
              {historicalRecords.map((record) => {
                const source = reconstructionSource(record);
                return (
                  <li key={record.id}>
                    <div>
                      <span className="title">
                        {record.reconId} · {label(record.dataset)}
                      </span>
                      <div className="muted">
                        {source.event_date_start || "date unknown"} · {source.quantity || "quantity unknown"}
                        {source.unit ? ` ${source.unit}` : ""}
                      </div>
                      <div className="muted">
                        {label(record.classification)} · confidence {record.confidence} · {label(record.reconciliationStatus)}
                      </div>
                    </div>
                    <Badge tone="outline">not current stock</Badge>
                  </li>
                );
              })}
            </ul>
          </div>
        </Section>
      ) : null}

      {canWrite ? (
        <Section title="Record" id="actions" hint="Short, context-aware forms. Unknown values stay blank.">
          <AquacultureForms
            units={unitOptions}
            cohorts={cohortOptions}
            incidents={incidentOptions}
            divisionId={division?.id}
            canWrite={canWrite}
            returnTo="/operations/aquaculture"
            showSetup
          />
        </Section>
      ) : null}

      <Section title="Incident history">
        <div className="card">
          {incidents.length === 0 ? (
            <p className="empty">No incident recorded.</p>
          ) : (
            <ul className="list tight">
              {incidents.slice(0, 10).map((incident) => (
                <li key={incident.id}>
                  <div>
                    <span className="title">{label(incident.type)}</span>
                    <div className="muted">
                      {incident.unit.name}
                      {incident.cohort ? ` — ${incident.cohort.label}` : ""} · {shortDateTime(incident.startedAt)}
                    </div>
                    {incident.resolutionNotes ? <div className="muted">Resolution: {incident.resolutionNotes}</div> : null}
                    {incident.evidence.length > 0 ? (
                      <div className="row">
                        {incident.evidence.map((item) => (
                          <a key={item.id} className="badge" href={`/api/media/${item.id}`} target="_blank" rel="noreferrer">
                            Evidence
                          </a>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <Badge tone={incident.status === "RESOLVED" ? "ok" : incident.status === "OPEN" ? "danger" : "warn"}>
                    {label(incident.status)}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Section>

      <div className="muted-sm" style={{ marginTop: 18 }}>
        Showing {units.length} unit(s) · current fish {summary.activeFish.toLocaleString("en-NG")} ·{" "}
        {summary.historicalCohorts} historical cohort balance(s) excluded
      </div>
    </AppShell>
  );
}
