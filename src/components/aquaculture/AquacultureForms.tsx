import { Detail } from "@/components/Detail";
import {
  addCohortAction,
  addCycleAction,
  addFeedingAction,
  addIncidentAction,
  addInspectionAction,
  addMortalityAction,
  addObservationAction,
  addRecountAction,
  addTreatmentAction,
  addUnitAction
} from "@/app/actions";
import { nowIso, today } from "@/lib/format";

export type AquaUnitOption = {
  id: string;
  name: string;
  divisionId: string;
  activeCycles: Array<{
    id: string;
    name: string;
    cohorts: Array<{ id: string; label: string; currentQuantity: number }>;
  }>;
};

export type AquaCohortOption = {
  id: string;
  label: string;
  currentQuantity: number;
  unitId: string;
  unitName: string;
  cycleId: string;
  cycleName: string;
};

export type AquaIncidentOption = {
  id: string;
  type: string;
  status: string;
  unitName: string;
};

type Props = {
  units: AquaUnitOption[];
  cohorts: AquaCohortOption[];
  incidents: AquaIncidentOption[];
  divisionId?: string;
  canWrite: boolean;
  returnTo: string;
  fixedUnit?: { id: string; name: string };
  fixedCohort?: { id: string; label: string; cycleId: string; unitId: string };
  showSetup?: boolean;
};

const FIELD = "form-grid two";

export function AquacultureForms({
  units,
  cohorts,
  incidents,
  divisionId,
  canWrite,
  returnTo,
  fixedUnit,
  fixedCohort,
  showSetup = false
}: Props) {
  if (!canWrite) return null;

  const keys = {
    recount: crypto.randomUUID(),
    inspection: crypto.randomUUID(),
    feeding: crypto.randomUUID(),
    treatment: crypto.randomUUID()
  };

  const unitOptions = fixedUnit ? units.filter((unit) => unit.id === fixedUnit.id) : units;
  const cycleOptions = unitOptions.flatMap((unit) =>
    unit.activeCycles.map((cycle) => ({ ...cycle, unitId: unit.id, unitName: unit.name }))
  );
  const cohortOptions = fixedCohort ? cohorts.filter((cohort) => cohort.id === fixedCohort.id) : cohorts;
  const defaultUnit = fixedUnit?.id ?? unitOptions[0]?.id ?? "";
  const defaultCycle = fixedCohort?.cycleId ?? cycleOptions[0]?.id ?? "";
  const defaultCohort = fixedCohort?.id ?? cohortOptions[0]?.id ?? "";
  const returnField = <input type="hidden" name="returnTo" value={returnTo} />;

  if (units.length === 0 && !showSetup) {
    return (
      <div className="card">
        <p className="empty">Record a tank or pond and a production cycle before field operations.</p>
      </div>
    );
  }

  const setup = showSetup ? (
    <div className="card">
      <h3>Set up the unit</h3>
      {divisionId ? (
        <Detail id="action-unit" summary="Add a tank, pond or hatchery">
          <form action={addUnitAction}>
            {returnField}
            <input type="hidden" name="divisionId" value={divisionId} />
            <div className={FIELD}>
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
            <input id="unitCapacity" name="capacity" type="number" min={1} inputMode="numeric" />
            <button className="btn" type="submit" style={{ marginTop: 12 }}>
              Save unit
            </button>
          </form>
        </Detail>
      ) : null}

      <Detail id="action-cycle" summary="Start a production cycle">
        <form action={addCycleAction}>
          {returnField}
          {fixedUnit ? (
            <input type="hidden" name="unitId" value={fixedUnit.id} />
          ) : (
            <>
              <label htmlFor="cycleUnit">Unit</label>
              <select id="cycleUnit" name="unitId" required defaultValue={defaultUnit}>
                {unitOptions.length > 0 ? (
                  unitOptions.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name}
                    </option>
                  ))
                ) : (
                  <option value="">Add a unit first</option>
                )}
              </select>
            </>
          )}
          <div className={FIELD}>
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
      </Detail>

      <Detail id="action-cohort" summary="Add a cohort">
        {cycleOptions.length === 0 ? (
          <p className="empty">Start an active cycle first.</p>
        ) : (
          <form action={addCohortAction}>
            {returnField}
            <label htmlFor="cohortCycle">Cycle</label>
            <select id="cohortCycle" name="cycleId" required defaultValue={defaultCycle}>
              {cycleOptions.map((cycle) => (
                <option key={cycle.id} value={cycle.id}>
                  {cycle.unitName} — {cycle.name}
                </option>
              ))}
            </select>
            <div className={FIELD}>
              <div>
                <label htmlFor="cohortLabel">Label</label>
                <input id="cohortLabel" name="label" required maxLength={80} />
              </div>
              <div>
                <label htmlFor="cohortQuantity">Quantity</label>
                <input id="cohortQuantity" name="quantity" type="number" min={1} required inputMode="numeric" />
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
                <input id="cohortWeight" name="avgWeightG" type="number" min={0} step="0.01" inputMode="decimal" />
              </div>
            </div>
            <button className="btn" type="submit" style={{ marginTop: 12 }}>
              Save cohort
            </button>
          </form>
        )}
      </Detail>
    </div>
  ) : null;

  const unitField = fixedUnit ? (
    <input type="hidden" name="unitId" value={fixedUnit.id} />
  ) : (
    <>
      <label htmlFor="opsUnit">Unit</label>
      <select id="opsUnit" name="unitId" required defaultValue={defaultUnit}>
        {unitOptions.map((unit) => (
          <option key={unit.id} value={unit.id}>
            {unit.name}
          </option>
        ))}
      </select>
    </>
  );

  const cohortField = fixedCohort ? (
    <>
      <input type="hidden" name="cohortId" value={fixedCohort.id} />
      <input type="hidden" name="cycleId" value={fixedCohort.cycleId} />
    </>
  ) : (
    <>
      <label htmlFor="obsCohort">Cohort (optional)</label>
      <select id="obsCohort" name="cohortId" defaultValue="">
        <option value="">Whole unit</option>
        {cohortOptions.map((cohort) => (
          <option key={cohort.id} value={cohort.id}>
            {cohort.unitName} — {cohort.label} ({cohort.currentQuantity} recorded)
          </option>
        ))}
      </select>
    </>
  );

  return (
    <>
      {setup}

      <section id="actions">
        <div className="quick">
          <a href="#action-water">
            <span className="ico" aria-hidden="true">WTR</span>
            <span className="t">Water &amp; pump</span>
            <span className="d">Pump, power and water observation.</span>
          </a>
          <a href="#action-feeding">
            <span className="ico" aria-hidden="true">FEED</span>
            <span className="t">Feeding event</span>
            <span className="d">One event per feeding, morning or evening.</span>
          </a>
          <a href="#action-inspection">
            <span className="ico" aria-hidden="true">INSP</span>
            <span className="t">Mortality inspection</span>
            <span className="d">Record a check even when no fish died.</span>
          </a>
          <a href="#action-recount">
            <span className="ico" aria-hidden="true">CNT</span>
            <span className="t">Recount</span>
            <span className="d">Estimated or verified count.</span>
          </a>
          <a href="#action-treatment">
            <span className="ico" aria-hidden="true">MED</span>
            <span className="t">Treatment</span>
            <span className="d">Dose and unit are shown together.</span>
          </a>
          <a href="#action-incident">
            <span className="ico" aria-hidden="true">INC</span>
            <span className="t">Incident</span>
            <span className="d">Water, power, pump or disease.</span>
          </a>
          <a href="#action-growth">
            <span className="ico" aria-hidden="true">GRW</span>
            <span className="t">Growth / grading</span>
            <span className="d">Observation without changing stock.</span>
          </a>
          <a href="#action-mortality">
            <span className="ico" aria-hidden="true">MORT</span>
            <span className="t">Mortality (legacy)</span>
            <span className="d">Standalone loss outside an inspection.</span>
          </a>
        </div>

        <div className="card">
          <Detail id="action-water" summary="Water and pump check">
            <form action={addObservationAction}>
              {returnField}
              {unitField}
              <div className={FIELD}>
                <div>
                  <label htmlFor="obsKind">Check type</label>
                  <select id="obsKind" name="kind" defaultValue="WATER_CHECK">
                    <option value="WATER_CHECK">Water check</option>
                    <option value="PUMP_CHECK">Pump check</option>
                    <option value="OTHER">Other</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="obsAt">Observed at</label>
                  <input id="obsAt" name="observedAt" type="datetime-local" defaultValue={nowIso()} />
                </div>
                <div>
                  <label htmlFor="obsTemp">Water temperature (°C)</label>
                  <input id="obsTemp" name="waterTempC" type="number" step="0.1" inputMode="decimal" placeholder="Leave blank if unknown" />
                </div>
                <div>
                  <label htmlFor="obsPh">pH</label>
                  <input id="obsPh" name="ph" type="number" step="0.1" min={0} max={14} inputMode="decimal" placeholder="Leave blank if unknown" />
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
              {cohortField}
              <label htmlFor="obsNotes">Notes</label>
              <textarea id="obsNotes" name="notes" placeholder="What did you see?" />
              <p className="muted">Unknown readings stay blank. Do not enter 0 unless the meter actually read zero.</p>
              <button className="btn wide" type="submit">
                Save check
              </button>
            </form>
          </Detail>

          <Detail id="action-feeding" summary="Record a feeding event">
            <form action={addFeedingAction}>
              {returnField}
              <input type="hidden" name="idempotencyKey" value={keys.feeding} />
              {unitField}
              <div className={FIELD}>
                <div>
                  <label htmlFor="feedAt">Fed at</label>
                  <input id="feedAt" name="fedAt" type="datetime-local" defaultValue={nowIso()} required />
                </div>
                <div>
                  <label htmlFor="feedType">Feed type</label>
                  <input id="feedType" name="feedType" defaultValue="Grower feed" maxLength={120} required />
                </div>
                <div>
                  <label htmlFor="feedQuantity">Quantity</label>
                  <input id="feedQuantity" name="quantity" type="number" step="0.001" min={0} inputMode="decimal" />
                </div>
                <div>
                  <label htmlFor="feedUnitName">Unit</label>
                  <select id="feedUnitName" name="quantityUnit" defaultValue="kg">
                    <option value="kg">kg</option>
                    <option value="g">g</option>
                    <option value="sacks">sacks</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="feedStatus">Outcome</label>
                  <select id="feedStatus" name="status" defaultValue="FED">
                    <option value="FED">Fed</option>
                    <option value="PARTIAL">Partially fed</option>
                    <option value="NOT_FED">Not fed</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="feedReason">Reason (required when not fed)</label>
                  <input id="feedReason" name="reason" maxLength={1000} placeholder="e.g. pump failure" />
                </div>
              </div>
              {cohortField}
              <label htmlFor="feedNotes">Notes</label>
              <textarea id="feedNotes" name="notes" />
              <p className="muted">Each feeding is a separate event. Morning and evening stay separate; the daily total is derived.</p>
              <button className="btn wide" type="submit">
                Save feeding
              </button>
            </form>
          </Detail>

          <Detail id="action-inspection" summary="Record a mortality inspection">
            <form action={addInspectionAction}>
              {returnField}
              <input type="hidden" name="idempotencyKey" value={keys.inspection} />
              {unitField}
              <div className={FIELD}>
                <div>
                  <label htmlFor="inspectAt">Inspected at</label>
                  <input id="inspectAt" name="inspectedAt" type="datetime-local" defaultValue={nowIso()} required />
                </div>
                <div>
                  <label htmlFor="inspectMortality">Fish found dead</label>
                  <input
                    id="inspectMortality"
                    name="mortalityCount"
                    type="number"
                    min={0}
                    required
                    inputMode="numeric"
                    placeholder="Enter 0 only if checked and none"
                  />
                </div>
              </div>
              {cohortField}
              <label htmlFor="inspectNotes">Notes</label>
              <textarea id="inspectNotes" name="notes" />
              <p className="muted">Zero mortality is a real observation. A blank form is not an inspection.</p>
              <button className="btn wide" type="submit">
                Save inspection
              </button>
            </form>
          </Detail>

          <Detail id="action-recount" summary="Recount a cohort">
            {cohortOptions.length === 0 ? (
              <p className="empty">Record a cohort first.</p>
            ) : (
              <form action={addRecountAction}>
                {returnField}
                <input type="hidden" name="idempotencyKey" value={keys.recount} />
                {fixedCohort ? null : unitField}
                <div className={FIELD}>
                  {fixedCohort ? null : (
                    <div>
                      <label htmlFor="recountCycle">Cycle</label>
                      <select id="recountCycle" name="cycleId" required defaultValue={defaultCycle}>
                        {cycleOptions.map((cycle) => (
                          <option key={cycle.id} value={cycle.id}>
                            {cycle.unitName} — {cycle.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  {fixedCohort ? (
                    <>
                      <input type="hidden" name="cycleId" value={fixedCohort.cycleId} />
                      <input type="hidden" name="cohortId" value={fixedCohort.id} />
                    </>
                  ) : (
                    <div>
                      <label htmlFor="recountCohort">Cohort</label>
                      <select id="recountCohort" name="cohortId" required defaultValue={defaultCohort}>
                        {cohortOptions.map((cohort) => (
                          <option key={cohort.id} value={cohort.id}>
                            {cohort.unitName} — {cohort.label} ({cohort.currentQuantity} recorded)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div>
                    <label htmlFor="recountQuantity">Observed quantity</label>
                    <input id="recountQuantity" name="resultingQuantity" type="number" min={0} required inputMode="numeric" />
                  </div>
                  <div>
                    <label htmlFor="recountMethod">Method</label>
                    <select id="recountMethod" name="method" defaultValue="VERIFIED_COUNT">
                      <option value="VERIFIED_COUNT">Verified count</option>
                      <option value="ESTIMATED_COUNT">Estimated count</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="recountAt">Recounted at</label>
                    <input id="recountAt" name="recountedAt" type="datetime-local" defaultValue={nowIso()} required />
                  </div>
                </div>
                <label htmlFor="recountDetails">How was the count taken?</label>
                <input id="recountDetails" name="methodDetails" maxLength={1000} />
                <label htmlFor="recountReason">Reason for the adjustment</label>
                <input id="recountReason" name="reason" maxLength={1000} />
                <p className="muted">An estimate is recorded as an estimate. It never becomes a verified count.</p>
                <button className="btn wide" type="submit">
                  Save recount
                </button>
              </form>
            )}
          </Detail>

          <Detail id="action-treatment" summary="Record a treatment">
            <form action={addTreatmentAction}>
              {returnField}
              <input type="hidden" name="idempotencyKey" value={keys.treatment} />
              {unitField}
              <div className={FIELD}>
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
                  <input id="treatDose" name="doseAmount" type="number" min={0} step="0.001" inputMode="decimal" />
                </div>
                <div>
                  <label htmlFor="treatDoseUnit">Dose unit</label>
                  <input id="treatDoseUnit" name="doseUnit" maxLength={20} placeholder="e.g. ml, g" />
                </div>
                <div>
                  <label htmlFor="treatConcentration">Concentration</label>
                  <input id="treatConcentration" name="concentration" type="number" min={0} step="0.001" inputMode="decimal" />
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
                  <input id="treatWithdrawalDays" name="withdrawalDays" type="number" min={0} inputMode="numeric" />
                </div>
                <div>
                  <label htmlFor="treatWithdrawalUntil">Withdrawal until (optional)</label>
                  <input id="treatWithdrawalUntil" name="withdrawalUntil" type="date" />
                </div>
                <div>
                  <label htmlFor="treatIncident">Linked incident (optional)</label>
                  <select id="treatIncident" name="incidentId" defaultValue="">
                    <option value="">None</option>
                    {incidents.map((incident) => (
                      <option key={incident.id} value={incident.id}>
                        {incident.type.replaceAll("_", " ").toLowerCase()} — {incident.unitName} ({incident.status})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {cohortField}
              <label htmlFor="treatReason">Reason for treatment</label>
              <input id="treatReason" name="reason" required maxLength={2000} />
              <label htmlFor="treatNotes">Notes</label>
              <textarea id="treatNotes" name="notes" />
              <button className="btn wide" type="submit">
                Save treatment
              </button>
            </form>
          </Detail>

          <Detail id="action-incident" summary="Report an incident">
            <form action={addIncidentAction}>
              {returnField}
              {unitField}
              <div className={FIELD}>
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
                  <label htmlFor="incidentAt">Started at</label>
                  <input id="incidentAt" name="startedAt" type="datetime-local" defaultValue={nowIso()} />
                </div>
              </div>
              {cohortField}
              <label htmlFor="incidentDescription">What happened</label>
              <textarea id="incidentDescription" name="description" required />
              <button className="btn wide" type="submit">
                Save incident
              </button>
            </form>
          </Detail>

          <Detail id="action-growth" summary="Record a growth or grading observation">
            <form action={addObservationAction}>
              {returnField}
              {unitField}
              <div className={FIELD}>
                <div>
                  <label htmlFor="growthKind">Observation</label>
                  <select id="growthKind" name="kind" defaultValue="GROWTH">
                    <option value="GROWTH">Growth</option>
                    <option value="GRADING">Grading</option>
                    <option value="FEEDING">Feeding observation</option>
                    <option value="OTHER">Other</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="growthAt">Observed at</label>
                  <input id="growthAt" name="observedAt" type="datetime-local" defaultValue={nowIso()} />
                </div>
              </div>
              {cohortField}
              <label htmlFor="growthNotes">Observation</label>
              <textarea id="growthNotes" name="notes" placeholder="Weight sample, size spread, grading outcome. Unknown stays blank." />
              <button className="btn wide" type="submit">
                Save observation
              </button>
            </form>
          </Detail>

          <Detail id="action-mortality" summary="Record standalone mortality (legacy)">
            {cohortOptions.length === 0 ? (
              <p className="empty">Record a cohort first.</p>
            ) : (
              <form action={addMortalityAction}>
                {returnField}
                {fixedCohort ? (
                  <input type="hidden" name="cohortId" value={fixedCohort.id} />
                ) : (
                  <>
                    <label htmlFor="mortCohort">Cohort</label>
                    <select id="mortCohort" name="cohortId" required defaultValue={defaultCohort}>
                      {cohortOptions.map((cohort) => (
                        <option key={cohort.id} value={cohort.id}>
                          {cohort.unitName} — {cohort.label} ({cohort.currentQuantity} left)
                        </option>
                      ))}
                    </select>
                  </>
                )}
                <div className={FIELD}>
                  <div>
                    <label htmlFor="mortQuantity">Number lost</label>
                    <input id="mortQuantity" name="quantity" type="number" min={1} required inputMode="numeric" />
                  </div>
                  <div>
                    <label htmlFor="mortAt">When</label>
                    <input id="mortAt" name="occurredAt" type="date" defaultValue={today()} />
                  </div>
                </div>
                <label htmlFor="mortCause">Cause (if known)</label>
                <input id="mortCause" name="cause" maxLength={500} />
                <button className="btn wide" type="submit">
                  Save mortality
                </button>
              </form>
            )}
          </Detail>
        </div>
      </section>
    </>
  );
}
