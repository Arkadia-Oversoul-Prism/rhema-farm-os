import { AppShell } from "@/components/AppShell";
import { Notice } from "@/components/Notice";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import {
  isActiveCycle,
  listFeedingEvents,
  listIncidents,
  listInspections,
  listRecounts,
  listTreatments,
  listUnits,
  summariseAquacultureUnits,
  summariseFeedingByDay
} from "@/lib/services/aquaculture";
import {
  listHistoricalReconstructionRecords,
  reconstructionSource
} from "@/lib/services/historical-import";
import {
  addCohortAction,
  addCycleAction,
  addFeedingAction,
  addIncidentAction,
  addIncidentEvidenceAction,
  addInspectionAction,
  addMortalityAction,
  addObservationAction,
  addRecountAction,
  addTreatmentAction,
  addUnitAction,
  resolveIncidentAction
} from "@/app/actions";
import { label, shortDate, today, nowIso } from "@/lib/format";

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

  const [rawUnits, incidents, recounts, inspections, feedingEvents, treatments, historicalRecords] =
    await Promise.all([
      listUnits(actor, division?.id, { includeHistorical: true }),
      listIncidents(actor),
      listRecounts(actor, { ...historyFilter, limit: 25 }),
      listInspections(actor, { ...historyFilter, limit: 25 }),
      listFeedingEvents(actor, { ...historyFilter, limit: 50 }),
      listTreatments(actor, { ...historyFilter, limit: 25 }),
      listHistoricalReconstructionRecords(actor, { limit: 25 })
    ]);

  const units = rawUnits.map((unit) => {
    const activeCycles = unit.cycles.filter(isActiveCycle);
    const historicalCycles = unit.cycles.filter((cycle) => !isActiveCycle(cycle));
    return { ...unit, activeCycles, historicalCycles };
  });
  const summary = summariseAquacultureUnits(units);
  const cohorts = units.flatMap((unit) =>
    unit.activeCycles.flatMap((cycle) =>
      cycle.cohorts.map((cohort) => ({ ...cohort, cycleName: cycle.name, unitName: unit.name }))
    )
  );
  const totalFish = summary.activeFish;
  const openIncidents = incidents.filter((incident) => incident.status !== "RESOLVED");
  const feedTotals = summariseFeedingByDay(feedingEvents);
  const lastInspectionByCohort = new Map<string, (typeof inspections)[number]>();
  for (const inspection of inspections) {
    if (inspection.cohortId && !lastInspectionByCohort.has(inspection.cohortId)) {
      lastInspectionByCohort.set(inspection.cohortId, inspection);
    }
  }

  const keys = {
    recount: crypto.randomUUID(),
    inspection: crypto.randomUUID(),
    feeding: crypto.randomUUID(),
    treatment: crypto.randomUUID()
  };

  return (
    <AppShell
      actor={actor}
      title="Aquaculture"
      subtitle="Tanks, ponds, cohorts, recounts, inspections, feeding, treatments and incidents."
    >
      <Notice ok={ok} error={error} />

      <div className="grid three">
        <div className="stat">
          <b>{units.length}</b>
          <span>Units</span>
        </div>
        <div className="stat">
          <b>{totalFish.toLocaleString("en-NG")}</b>
          <span>Fish recorded (active cycles)</span>
        </div>
        <div className="stat">
          <b>{openIncidents.length}</b>
          <span>Unresolved incidents</span>
        </div>
      </div>
      <p className="muted">
        Historical and planned cycles stay visible per unit, but their cohorts are excluded from the active fish total.
        {summary.historicalCohorts > 0
          ? ` ${summary.historicalCohorts} historical cohort(s) are shown separately.`
          : ""}
      </p>

      <h2>Unresolved incidents</h2>
      <div className="card">
        {openIncidents.length === 0 ? (
          <p className="empty">No open water or power incidents.</p>
        ) : (
          openIncidents.map((incident) => (
            <div key={incident.id} className="card" style={{ margin: "8px 0" }}>
              <div className="spread">
                <strong>{label(incident.type)}</strong>
                <span className={incident.status === "OPEN" ? "badge red" : "badge warn"}>{incident.status}</span>
              </div>
              <div className="muted">
                {incident.unit.name} · started {shortDateTime(incident.startedAt)}
                {incident.cohort ? ` · ${incident.cohort.label}` : ""}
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
                  <form action={addIncidentEvidenceAction} encType="multipart/form-data">
                    <input type="hidden" name="id" value={incident.id} />
                    <label htmlFor={`evidence-${incident.id}`}>Attach evidence</label>
                    <input id={`evidence-${incident.id}`} name="file" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" />
                    <button className="btn secondary small" type="submit" style={{ marginTop: 8 }}>
                      Upload evidence
                    </button>
                  </form>
                  <form action={resolveIncidentAction}>
                    <input type="hidden" name="id" value={incident.id} />
                    <input type="hidden" name="status" value="RESOLVED" />
                    <label htmlFor={`resolution-${incident.id}`}>What was done</label>
                    <input id={`resolution-${incident.id}`} name="resolutionNotes" required maxLength={2000} />
                    <button className="btn" type="submit" style={{ marginTop: 8 }}>
                      Mark resolved
                    </button>
                  </form>
                </>
              ) : null}
            </div>
          ))
        )}
      </div>

      <h2>Units and cohorts</h2>
      {units.length === 0 ? <p className="empty">No tanks or ponds recorded.</p> : null}
      {units.map((unit) => (
        <div className="card" key={unit.id}>
          <div className="spread">
            <div>
              <strong>{unit.name}</strong>
              <div className="muted">
                {label(unit.type)}
                {unit.capacity ? ` · capacity ${unit.capacity}` : ""}
              </div>
            </div>
            <span className="badge">
              {unit.activeCycles.length} active · {unit.historicalCycles.length} historical/planned
            </span>
          </div>
          {unit.activeCycles.length === 0 ? (
            <p className="empty">
              {unit.historicalCycles.length > 0
                ? `No active cycle. ${unit.historicalCycles.length} historical or planned cycle(s) are listed below and excluded from current stock.`
                : "No cycle recorded for this unit."}
            </p>
          ) : null}
          {unit.activeCycles.map((cycle) => (
            <div key={cycle.id} style={{ marginTop: 8 }}>
              <div className="muted">
                {cycle.name} · {cycle.species} · started {shortDate(cycle.startedAt)}
              </div>
              <ul className="list">
                {cycle.cohorts.map((cohort) => {
                  const last = lastInspectionByCohort.get(cohort.id);
                  return (
                    <li key={cohort.id}>
                      <div>
                        <strong>{cohort.label}</strong>
                        <div className="muted">
                          {label(cohort.stage)} · {cohort.currentQuantity} of {cohort.quantity} remaining
                        </div>
                      </div>
                      {last ? (
                        <span className={last.mortalityCount > 0 ? "badge red" : "badge ok"}>
                          {last.mortalityCount > 0 ? "Inspected — mortality recorded" : "Inspected — zero mortality"}
                        </span>
                      ) : (
                        <span className="badge warn">No documented inspection</span>
                      )}
                    </li>
                  );
                })}
                {cycle.cohorts.length === 0 ? <li className="muted">No cohort recorded.</li> : null}
              </ul>
            </div>
          ))}
          {unit.historicalCycles.length > 0 ? (
            <details style={{ marginTop: 12 }}>
              <summary>
                Historical / planned cycles ({unit.historicalCycles.length}) — excluded from current stock
              </summary>
              {unit.historicalCycles.map((cycle) => (
                <div key={cycle.id} style={{ marginTop: 8 }}>
                  <div className="muted">
                    {cycle.name} · {label(cycle.status)} · {cycle.species} · started {shortDate(cycle.startedAt)}
                    {cycle.endedAt ? ` · ended ${shortDate(cycle.endedAt)}` : ""}
                  </div>
                  <ul className="list">
                    {cycle.cohorts.map((cohort) => (
                      <li key={cohort.id}>
                        <div>
                          <strong>{cohort.label}</strong>
                          <div className="muted">
                            {label(cohort.stage)} · historical balance {cohort.currentQuantity} (original{" "}
                            {cohort.quantity})
                          </div>
                        </div>
                        <span className="badge">not current stock</span>
                      </li>
                    ))}
                    {cycle.cohorts.length === 0 ? <li className="muted">No cohort recorded.</li> : null}
                  </ul>
                </div>
              ))}
            </details>
          ) : null}
        </div>
      ))}

      {historicalRecords.length > 0 ? (
        <>
          <h2>Historical reconstruction</h2>
          <div className="card">
            <p className="muted">
              Reconstructed Phase 2 records archived for reference. They are not operational stock and do not affect
              current quantities.
            </p>
            <ul className="list">
              {historicalRecords.map((record) => {
                const source = reconstructionSource(record);
                return (
                  <li key={record.id}>
                    <div>
                      <strong>
                        {record.reconId} · {label(record.dataset)}
                      </strong>
                      <div className="muted">
                        {source.event_date_start || "date unknown"} · {source.quantity || "quantity unknown"}
                        {source.unit ? ` ${source.unit}` : ""} · {label(record.classification)}
                      </div>
                      <div className="muted">{source.description}</div>
                      <div className="muted">
                        Source: {label(record.sourceClass)} · confidence {record.confidence} ·{" "}
                        {label(record.reconciliationStatus)}
                      </div>
                    </div>
                    <span className="badge">not current stock</span>
                  </li>
                );
              })}
            </ul>
            <p className="muted">
              <a href="/archive">Open the full historical archive</a>
              {actor.role === "ADMIN" ? (
                <>
                  {" · "}
                  <a href="/admin/historical-import">Manage historical import</a>
                </>
              ) : null}
            </p>
          </div>
        </>
      ) : null}

      {canWrite ? (
        <>
          <h2>Record</h2>
          <div className="card">
            {division ? (
              <details>
                <summary>Add a tank or pond</summary>
                <form action={addUnitAction}>
                  <input type="hidden" name="divisionId" value={division.id} />
                  <div className="form-grid two">
                    <div>
                      <label htmlFor="unitName">Name</label>
                      <input id="unitName" name="name" required maxLength={80} />
                    </div>
                    <div>
                      <label htmlFor="unitType">Type</label>
                      <select id="unitType" name="type" defaultValue="TANK">
                        <option value="TANK">Tank</option>
                        <option value="POND">Pond</option>
                        <option value="HATCHERY">Hatchery</option>
                      </select>
                    </div>
                  </div>
                  <label htmlFor="unitCapacity">Capacity (optional)</label>
                  <input id="unitCapacity" name="capacity" type="number" min={1} />
                  <button className="btn" type="submit" style={{ marginTop: 12 }}>
                    Save unit
                  </button>
                </form>
              </details>
            ) : null}

            <details>
              <summary>Start a production cycle</summary>
              <form action={addCycleAction}>
                <label htmlFor="cycleUnit">Unit</label>
                <select id="cycleUnit" name="unitId" required>
                  {units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name}
                    </option>
                  ))}
                </select>
                <div className="form-grid two">
                  <div>
                    <label htmlFor="cycleName">Cycle name</label>
                    <input id="cycleName" name="name" required maxLength={80} />
                  </div>
                  <div>
                    <label htmlFor="cycleSpecies">Species</label>
                    <input id="cycleSpecies" name="species" defaultValue="Catfish" maxLength={60} />
                  </div>
                  <div>
                    <label htmlFor="cycleStarted">Started on</label>
                    <input id="cycleStarted" name="startedAt" type="date" defaultValue={today()} required />
                  </div>
                  <div>
                    <label htmlFor="cycleBroodstock">Broodstock reference</label>
                    <input id="cycleBroodstock" name="broodstockRef" maxLength={120} />
                  </div>
                </div>
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save cycle
                </button>
              </form>
            </details>

            <details>
              <summary>Add a cohort</summary>
              <form action={addCohortAction}>
                <label htmlFor="cohortCycle">Cycle</label>
                <select id="cohortCycle" name="cycleId" required>
                  {units.flatMap((unit) =>
                    unit.activeCycles.map((cycle) => (
                      <option key={cycle.id} value={cycle.id}>
                        {unit.name} — {cycle.name}
                      </option>
                    ))
                  )}
                </select>
                <div className="form-grid two">
                  <div>
                    <label htmlFor="cohortLabel">Label</label>
                    <input id="cohortLabel" name="label" required maxLength={80} />
                  </div>
                  <div>
                    <label htmlFor="cohortQuantity">Quantity</label>
                    <input id="cohortQuantity" name="quantity" type="number" min={1} required />
                  </div>
                  <div>
                    <label htmlFor="cohortStage">Stage</label>
                    <select id="cohortStage" name="stage" defaultValue="JUVENILE">
                      <option value="HATCHLING">Hatchling</option>
                      <option value="JUVENILE">Juvenile</option>
                      <option value="GROWER">Grower</option>
                      <option value="BROODSTOCK">Broodstock</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="cohortWeight">Average weight (g)</label>
                    <input id="cohortWeight" name="avgWeightG" type="number" min={0} step="0.01" />
                  </div>
                </div>
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save cohort
                </button>
              </form>
            </details>

            <details>
              <summary>Record a water or pump check</summary>
              <form action={addObservationAction}>
                <label htmlFor="obsUnit">Unit</label>
                <select id="obsUnit" name="unitId" required>
                  {units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name}
                    </option>
                  ))}
                </select>
                <div className="form-grid two">
                  <div>
                    <label htmlFor="obsCycle">Cycle (optional)</label>
                    <select id="obsCycle" name="cycleId" defaultValue="">
                      <option value="">All cycles</option>
                      {units.flatMap((unit) =>
                        unit.activeCycles.map((cycle) => (
                          <option key={cycle.id} value={cycle.id}>
                            {unit.name} — {cycle.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="obsCohort">Cohort (optional)</label>
                    <select id="obsCohort" name="cohortId" defaultValue="">
                      <option value="">Whole unit</option>
                      {cohorts.map((cohort) => (
                        <option key={cohort.id} value={cohort.id}>
                          {cohort.unitName} — {cohort.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="obsKind">Check</label>
                    <select id="obsKind" name="kind" defaultValue="WATER_CHECK">
                      <option value="WATER_CHECK">Water check</option>
                      <option value="PUMP_CHECK">Pump check</option>
                      <option value="FEEDING">Feeding</option>
                      <option value="GROWTH">Growth</option>
                      <option value="GRADING">Grading</option>
                      <option value="OTHER">Other</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="obsAt">When</label>
                    <input id="obsAt" name="observedAt" type="date" defaultValue={today()} />
                  </div>
                  <div>
                    <label htmlFor="obsTemp">Water temperature (°C)</label>
                    <input id="obsTemp" name="waterTempC" type="number" step="0.1" />
                  </div>
                  <div>
                    <label htmlFor="obsPh">pH</label>
                    <input id="obsPh" name="ph" type="number" step="0.1" min={0} max={14} />
                  </div>
                  <div>
                    <label htmlFor="obsPump">Pump running</label>
                    <select id="obsPump" name="pumpRunning" defaultValue="">
                      <option value="">Not checked</option>
                      <option value="yes">Yes</option>
                      <option value="no">No</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="obsPower">Power available</label>
                    <select id="obsPower" name="powerAvailable" defaultValue="">
                      <option value="">Not checked</option>
                      <option value="yes">Yes</option>
                      <option value="no">No</option>
                    </select>
                  </div>
                </div>
                <label htmlFor="obsNotes">Notes</label>
                <textarea id="obsNotes" name="notes" />
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save check
                </button>
              </form>
            </details>

            <details>
              <summary>Recount a cohort</summary>
              {cohorts.length === 0 ? <p className="empty">Record a cohort first.</p> : null}
              <ul className="list">
                {cohorts.map((cohort) => (
                  <li key={cohort.id}>
                    <span>
                      {cohort.unitName} — {cohort.label}
                    </span>
                    <span className="badge">{cohort.currentQuantity} recorded now</span>
                  </li>
                ))}
              </ul>
              <form action={addRecountAction}>
                <input type="hidden" name="idempotencyKey" value={keys.recount} />
                <label htmlFor="recountUnit">Unit</label>
                <select id="recountUnit" name="unitId" required>
                  {units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name}
                    </option>
                  ))}
                </select>
                <div className="form-grid two">
                  <div>
                    <label htmlFor="recountCycle">Cycle</label>
                    <select id="recountCycle" name="cycleId" required>
                      {units.flatMap((unit) =>
                        unit.activeCycles.map((cycle) => (
                          <option key={cycle.id} value={cycle.id}>
                            {unit.name} — {cycle.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="recountCohort">Cohort</label>
                    <select id="recountCohort" name="cohortId" required>
                      {cohorts.map((cohort) => (
                        <option key={cohort.id} value={cohort.id}>
                          {cohort.unitName} — {cohort.label} ({cohort.currentQuantity} recorded)
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="recountQuantity">New observed quantity</label>
                    <input id="recountQuantity" name="resultingQuantity" type="number" min={0} required />
                  </div>
                  <div>
                    <label htmlFor="recountMethod">Method</label>
                    <select id="recountMethod" name="method" defaultValue="VERIFIED_COUNT">
                      <option value="VERIFIED_COUNT">Verified count</option>
                      <option value="ESTIMATED_COUNT">Estimated count</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="recountAt">Actual recount time</label>
                    <input id="recountAt" name="recountedAt" type="datetime-local" defaultValue={nowIso()} required />
                  </div>
                </div>
                <label htmlFor="recountDetails">Method details</label>
                <input id="recountDetails" name="methodDetails" maxLength={1000} placeholder="How the count was taken" />
                <label htmlFor="recountReason">Reason for adjustment</label>
                <input id="recountReason" name="reason" maxLength={1000} />
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save recount
                </button>
              </form>
            </details>

            <details>
              <summary>Record a mortality inspection</summary>
              <form action={addInspectionAction}>
                <input type="hidden" name="idempotencyKey" value={keys.inspection} />
                <label htmlFor="inspectUnit">Unit</label>
                <select id="inspectUnit" name="unitId" required>
                  {units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name}
                    </option>
                  ))}
                </select>
                <div className="form-grid two">
                  <div>
                    <label htmlFor="inspectCycle">Cycle (optional)</label>
                    <select id="inspectCycle" name="cycleId" defaultValue="">
                      <option value="">Whole unit</option>
                      {units.flatMap((unit) =>
                        unit.activeCycles.map((cycle) => (
                          <option key={cycle.id} value={cycle.id}>
                            {unit.name} — {cycle.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="inspectCohort">Cohort (optional)</label>
                    <select id="inspectCohort" name="cohortId" defaultValue="">
                      <option value="">Whole unit</option>
                      {cohorts.map((cohort) => (
                        <option key={cohort.id} value={cohort.id}>
                          {cohort.unitName} — {cohort.label} ({cohort.currentQuantity} recorded)
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="inspectAt">Actual inspection time</label>
                    <input id="inspectAt" name="inspectedAt" type="datetime-local" defaultValue={nowIso()} required />
                  </div>
                  <div>
                    <label htmlFor="inspectMortality">Fish found dead (enter 0 for none)</label>
                    <input id="inspectMortality" name="mortalityCount" type="number" min={0} required />
                  </div>
                </div>
                <label htmlFor="inspectNotes">Notes</label>
                <textarea id="inspectNotes" name="notes" />
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save inspection
                </button>
              </form>
            </details>

            <details>
              <summary>Record an individual feeding event</summary>
              <form action={addFeedingAction}>
                <input type="hidden" name="idempotencyKey" value={keys.feeding} />
                <label htmlFor="feedUnit">Unit</label>
                <select id="feedUnit" name="unitId" required>
                  {units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name}
                    </option>
                  ))}
                </select>
                <div className="form-grid two">
                  <div>
                    <label htmlFor="feedCycle">Cycle (optional)</label>
                    <select id="feedCycle" name="cycleId" defaultValue="">
                      <option value="">Whole unit</option>
                      {units.flatMap((unit) =>
                        unit.activeCycles.map((cycle) => (
                          <option key={cycle.id} value={cycle.id}>
                            {unit.name} — {cycle.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="feedCohort">Cohort (optional)</label>
                    <select id="feedCohort" name="cohortId" defaultValue="">
                      <option value="">Whole unit</option>
                      {cohorts.map((cohort) => (
                        <option key={cohort.id} value={cohort.id}>
                          {cohort.unitName} — {cohort.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="feedAt">Actual feeding time</label>
                    <input id="feedAt" name="fedAt" type="datetime-local" defaultValue={nowIso()} required />
                  </div>
                  <div>
                    <label htmlFor="feedType">Feed type / name</label>
                    <input id="feedType" name="feedType" required maxLength={120} />
                  </div>
                  <div>
                    <label htmlFor="feedQuantity">Quantity supplied</label>
                    <input id="feedQuantity" name="quantity" type="number" min={0} step="0.001" />
                  </div>
                  <div>
                    <label htmlFor="feedUnitMeasure">Unit of measurement</label>
                    <input id="feedUnitMeasure" name="quantityUnit" defaultValue="kg" required maxLength={20} />
                  </div>
                  <div>
                    <label htmlFor="feedStatus">Status</label>
                    <select id="feedStatus" name="status" defaultValue="FED">
                      <option value="FED">Fed</option>
                      <option value="PARTIAL">Partial</option>
                      <option value="NOT_FED">Not fed</option>
                    </select>
                  </div>
                </div>
                <label htmlFor="feedReason">Reason (required when not fed)</label>
                <input id="feedReason" name="reason" maxLength={1000} />
                <label htmlFor="feedNotes">Notes</label>
                <textarea id="feedNotes" name="notes" />
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save feeding event
                </button>
              </form>
            </details>

            <details>
              <summary>Record a treatment</summary>
              <form action={addTreatmentAction}>
                <input type="hidden" name="idempotencyKey" value={keys.treatment} />
                <label htmlFor="treatUnit">Unit</label>
                <select id="treatUnit" name="unitId" required>
                  {units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name}
                    </option>
                  ))}
                </select>
                <div className="form-grid two">
                  <div>
                    <label htmlFor="treatCycle">Cycle (optional)</label>
                    <select id="treatCycle" name="cycleId" defaultValue="">
                      <option value="">Whole unit</option>
                      {units.flatMap((unit) =>
                        unit.activeCycles.map((cycle) => (
                          <option key={cycle.id} value={cycle.id}>
                            {unit.name} — {cycle.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="treatCohort">Cohort (optional)</label>
                    <select id="treatCohort" name="cohortId" defaultValue="">
                      <option value="">Whole unit</option>
                      {cohorts.map((cohort) => (
                        <option key={cohort.id} value={cohort.id}>
                          {cohort.unitName} — {cohort.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="treatIncident">Linked incident (optional)</label>
                    <select id="treatIncident" name="incidentId" defaultValue="">
                      <option value="">None</option>
                      {incidents.map((incident) => (
                        <option key={incident.id} value={incident.id}>
                          {label(incident.type)} — {incident.unit.name} ({incident.status})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="treatName">Treatment name</label>
                    <input id="treatName" name="name" required maxLength={120} />
                  </div>
                  <div>
                    <label htmlFor="treatIngredient">Active ingredient (if known)</label>
                    <input id="treatIngredient" name="activeIngredient" maxLength={120} />
                  </div>
                  <div>
                    <label htmlFor="treatMethod">Application method</label>
                    <input id="treatMethod" name="applicationMethod" maxLength={120} />
                  </div>
                  <div>
                    <label htmlFor="treatDose">Dose amount</label>
                    <input id="treatDose" name="doseAmount" type="number" min={0} step="0.001" />
                  </div>
                  <div>
                    <label htmlFor="treatDoseUnit">Dose unit</label>
                    <input id="treatDoseUnit" name="doseUnit" maxLength={20} placeholder="e.g. ml, g" />
                  </div>
                  <div>
                    <label htmlFor="treatConcentration">Concentration</label>
                    <input id="treatConcentration" name="concentration" type="number" min={0} step="0.001" />
                  </div>
                  <div>
                    <label htmlFor="treatConcentrationUnit">Concentration unit</label>
                    <input id="treatConcentrationUnit" name="concentrationUnit" maxLength={20} placeholder="e.g. mg/L" />
                  </div>
                  <div>
                    <label htmlFor="treatStarted">Started at</label>
                    <input id="treatStarted" name="startedAt" type="datetime-local" defaultValue={nowIso()} required />
                  </div>
                  <div>
                    <label htmlFor="treatEnded">Ended at (optional)</label>
                    <input id="treatEnded" name="endedAt" type="datetime-local" />
                  </div>
                  <div>
                    <label htmlFor="treatWithdrawalDays">Withdrawal period (days)</label>
                    <input id="treatWithdrawalDays" name="withdrawalDays" type="number" min={0} />
                  </div>
                  <div>
                    <label htmlFor="treatWithdrawalUntil">Withdrawal until (optional)</label>
                    <input id="treatWithdrawalUntil" name="withdrawalUntil" type="date" />
                  </div>
                </div>
                <label htmlFor="treatReason">Reason for treatment</label>
                <input id="treatReason" name="reason" required maxLength={2000} />
                <label htmlFor="treatNotes">Notes</label>
                <textarea id="treatNotes" name="notes" />
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save treatment
                </button>
              </form>
            </details>

            <details>
              <summary>Report an incident</summary>
              <form action={addIncidentAction}>
                <label htmlFor="incidentUnit">Unit</label>
                <select id="incidentUnit" name="unitId" required>
                  {units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name}
                    </option>
                  ))}
                </select>
                <div className="form-grid two">
                  <div>
                    <label htmlFor="incidentCycle">Cycle (optional)</label>
                    <select id="incidentCycle" name="cycleId" defaultValue="">
                      <option value="">Whole unit</option>
                      {units.flatMap((unit) =>
                        unit.activeCycles.map((cycle) => (
                          <option key={cycle.id} value={cycle.id}>
                            {unit.name} — {cycle.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="incidentCohort">Cohort (optional)</label>
                    <select id="incidentCohort" name="cohortId" defaultValue="">
                      <option value="">Whole unit</option>
                      {cohorts.map((cohort) => (
                        <option key={cohort.id} value={cohort.id}>
                          {cohort.unitName} — {cohort.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="incidentType">Type</label>
                    <select id="incidentType" name="type" defaultValue="POWER_OUTAGE">
                      <option value="WATER_OUTAGE">Water outage</option>
                      <option value="POWER_OUTAGE">Power outage</option>
                      <option value="PUMP_FAILURE">Pump failure</option>
                      <option value="WATER_QUALITY">Water quality</option>
                      <option value="DISEASE">Disease</option>
                      <option value="EQUIPMENT">Equipment</option>
                      <option value="OTHER">Other</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="incidentAt">Started</label>
                    <input id="incidentAt" name="startedAt" type="datetime-local" defaultValue={nowIso()} />
                  </div>
                </div>
                <label htmlFor="incidentDescription">What happened</label>
                <textarea id="incidentDescription" name="description" required />
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save incident
                </button>
              </form>
            </details>

            <details>
              <summary>Record standalone mortality (legacy)</summary>
              <form action={addMortalityAction}>
                <label htmlFor="mortCohort">Cohort</label>
                <select id="mortCohort" name="cohortId" required>
                  {cohorts.map((cohort) => (
                    <option key={cohort.id} value={cohort.id}>
                      {cohort.unitName} — {cohort.label} ({cohort.currentQuantity} left)
                    </option>
                  ))}
                </select>
                <div className="form-grid two">
                  <div>
                    <label htmlFor="mortQuantity">Number lost</label>
                    <input id="mortQuantity" name="quantity" type="number" min={1} required />
                  </div>
                  <div>
                    <label htmlFor="mortAt">When</label>
                    <input id="mortAt" name="occurredAt" type="date" defaultValue={today()} />
                  </div>
                </div>
                <label htmlFor="mortCause">Cause (if known)</label>
                <input id="mortCause" name="cause" maxLength={500} />
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save mortality
                </button>
              </form>
            </details>
          </div>
        </>
      ) : null}

      <h2>Recount history</h2>
      <div className="card">
        {recounts.length === 0 ? (
          <p className="empty">No recount recorded.</p>
        ) : (
          <ul className="list">
            {recounts.map((recount) => (
              <li key={recount.id}>
                <div>
                  <strong>
                    {recount.cohort.cycle.unit.name} — {recount.cohort.label}
                  </strong>
                  <div className="muted">
                    {recount.previousQuantity} → {recount.resultingQuantity} ({recount.difference >= 0 ? "+" : ""}
                    {recount.difference}) · {shortDateTime(recount.recountedAt)}
                  </div>
                  {recount.reason ? <div className="muted">{recount.reason}</div> : null}
                </div>
                <span className={recount.method === "VERIFIED_COUNT" ? "badge ok" : "badge warn"}>
                  {label(recount.method)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <h2>Inspection history</h2>
      <div className="card">
        {inspections.length === 0 ? (
          <p className="empty">No documented inspection.</p>
        ) : (
          <ul className="list">
            {inspections.map((inspection) => (
              <li key={inspection.id}>
                <div>
                  <strong>
                    {inspection.unit.name}
                    {inspection.cohort ? ` — ${inspection.cohort.label}` : " — whole unit"}
                  </strong>
                  <div className="muted">
                    {shortDateTime(inspection.inspectedAt)}
                    {inspection.notes ? ` · ${inspection.notes}` : ""}
                  </div>
                </div>
                <span className={inspection.mortalityCount > 0 ? "badge red" : "badge ok"}>
                  {inspection.mortalityCount > 0
                    ? `Inspected — ${inspection.mortalityCount} dead`
                    : "Inspected — zero mortality"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <h2>Feeding history</h2>
      <div className="card">
        {feedTotals.length > 0 ? (
          <div className="row" style={{ marginBottom: 8 }}>
            {feedTotals.map((total) => (
              <span key={`${total.date}-${total.unit}`} className="badge">
                {total.date}: {total.quantity} {total.unit}
              </span>
            ))}
          </div>
        ) : null}
        {feedingEvents.length === 0 ? (
          <p className="empty">No feeding event recorded.</p>
        ) : (
          <ul className="list">
            {feedingEvents.map((event) => (
              <li key={event.id}>
                <div>
                  <strong>
                    {event.unit.name}
                    {event.cohort ? ` — ${event.cohort.label}` : ""}
                  </strong>
                  <div className="muted">
                    {shortDateTime(event.fedAt)} · {event.feedType} · {Number(event.quantity)} {event.quantityUnit}
                    {event.reason ? ` · ${event.reason}` : ""}
                  </div>
                </div>
                <span className={event.status === "NOT_FED" ? "badge red" : event.status === "PARTIAL" ? "badge warn" : "badge ok"}>
                  {label(event.status)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <h2>Treatment history</h2>
      <div className="card">
        {treatments.length === 0 ? (
          <p className="empty">No treatment recorded.</p>
        ) : (
          <ul className="list">
            {treatments.map((treatment) => (
              <li key={treatment.id}>
                <div>
                  <strong>{treatment.name}</strong>
                  <div className="muted">
                    {treatment.unit.name}
                    {treatment.cohort ? ` — ${treatment.cohort.label}` : ""} · {shortDateTime(treatment.startedAt)}
                    {treatment.endedAt ? ` → ${shortDateTime(treatment.endedAt)}` : ""}
                  </div>
                  <div className="muted">
                    {treatment.activeIngredient ? `Ingredient: ${treatment.activeIngredient}. ` : ""}
                    {treatment.doseAmount ? `Dose: ${Number(treatment.doseAmount)} ${treatment.doseUnit ?? ""}. ` : ""}
                    {treatment.concentration
                      ? `Concentration: ${Number(treatment.concentration)} ${treatment.concentrationUnit ?? ""}. `
                      : ""}
                    {treatment.withdrawalDays !== null ? `Withdrawal: ${treatment.withdrawalDays} day(s). ` : ""}
                    {treatment.withdrawalUntil ? `Withdraw until ${shortDate(treatment.withdrawalUntil)}. ` : ""}
                    {treatment.incident ? `Linked incident: ${label(treatment.incident.type)}.` : ""}
                  </div>
                  <div className="muted">{treatment.reason}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <h2>Incident history</h2>
      <div className="card">
        {incidents.length === 0 ? (
          <p className="empty">No incident recorded.</p>
        ) : (
          <ul className="list">
            {incidents.map((incident) => (
              <li key={incident.id}>
                <div>
                  <strong>{label(incident.type)}</strong>
                  <div className="muted">
                    {incident.unit.name}
                    {incident.cohort ? ` — ${incident.cohort.label}` : ""} · {shortDateTime(incident.startedAt)}
                  </div>
                  <p>{incident.description}</p>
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
                <span className={incident.status === "RESOLVED" ? "badge ok" : incident.status === "OPEN" ? "badge red" : "badge warn"}>
                  {label(incident.status)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </AppShell>
  );
}
