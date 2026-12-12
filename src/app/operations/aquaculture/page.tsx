import { AppShell } from "@/components/AppShell";
import { Notice } from "@/components/Notice";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import { listIncidents, listUnits } from "@/lib/services/aquaculture";
import { addCohortAction, addCycleAction, addIncidentAction, addMortalityAction, addObservationAction, addUnitAction, resolveIncidentAction } from "@/app/actions";
import { label, shortDate, today } from "@/lib/format";

export const dynamic = "force-dynamic";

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

  const [units, incidents] = await Promise.all([listUnits(actor, division?.id), listIncidents(actor)]);
  const cohorts = units.flatMap((unit) =>
    unit.cycles.flatMap((cycle) => cycle.cohorts.map((cohort) => ({ ...cohort, cycleName: cycle.name, unitName: unit.name })))
  );
  const totalFish = cohorts.reduce((total, cohort) => total + cohort.currentQuantity, 0);
  const openIncidents = incidents.filter((incident) => incident.status !== "RESOLVED");

  return (
    <AppShell
      actor={actor}
      title="Aquaculture"
      subtitle="Tanks, ponds, cohorts, water checks and unresolved incidents."
    >
      <Notice ok={ok} error={error} />

      <div className="grid three">
        <div className="stat">
          <b>{units.length}</b>
          <span>Units</span>
        </div>
        <div className="stat">
          <b>{totalFish.toLocaleString("en-NG")}</b>
          <span>Fish recorded</span>
        </div>
        <div className="stat">
          <b>{openIncidents.length}</b>
          <span>Unresolved incidents</span>
        </div>
      </div>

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
                {incident.unit.name} · started {shortDate(incident.startedAt)}
              </div>
              <p>{incident.description}</p>
              {canWrite ? (
                <form action={resolveIncidentAction}>
                  <input type="hidden" name="id" value={incident.id} />
                  <input type="hidden" name="status" value="RESOLVED" />
                  <label htmlFor={`resolution-${incident.id}`}>What was done</label>
                  <input id={`resolution-${incident.id}`} name="resolutionNotes" required maxLength={2000} />
                  <button className="btn" type="submit" style={{ marginTop: 8 }}>
                    Mark resolved
                  </button>
                </form>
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
            <span className="badge">{unit.cycles.length} active cycle(s)</span>
          </div>
          {unit.cycles.length === 0 ? <p className="empty">No active cycle.</p> : null}
          {unit.cycles.map((cycle) => (
            <div key={cycle.id} style={{ marginTop: 8 }}>
              <div className="muted">
                {cycle.name} · {cycle.species} · started {shortDate(cycle.startedAt)}
              </div>
              <ul className="list">
                {cycle.cohorts.map((cohort) => (
                  <li key={cohort.id}>
                    <div>
                      <strong>{cohort.label}</strong>
                      <div className="muted">
                        {label(cohort.stage)} · {cohort.currentQuantity} of {cohort.quantity} remaining
                      </div>
                    </div>
                    <span className="badge">{cohort.avgWeightG ? `${cohort.avgWeightG}g` : "—"}</span>
                  </li>
                ))}
                {cycle.cohorts.length === 0 ? <li className="muted">No cohort recorded.</li> : null}
              </ul>
            </div>
          ))}
        </div>
      ))}

      {canWrite && division ? (
        <>
          <h2>Record</h2>
          <div className="card">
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
                    unit.cycles.map((cycle) => (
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
              <summary>Record mortality</summary>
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
                    <input id="incidentAt" name="startedAt" type="date" defaultValue={today()} />
                  </div>
                </div>
                <label htmlFor="incidentDescription">What happened</label>
                <textarea id="incidentDescription" name="description" required />
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save incident
                </button>
              </form>
            </details>
          </div>
        </>
      ) : null}
    </AppShell>
  );
}
