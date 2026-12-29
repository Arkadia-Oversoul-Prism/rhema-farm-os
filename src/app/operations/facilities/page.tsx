import { AppShell } from "@/components/AppShell";
import { Detail } from "@/components/Detail";
import { Notice } from "@/components/Notice";
import { Badge, EmptyState, Section } from "@/components/ui";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import { listFacilityRegister, listMaintenanceQueue } from "@/lib/services/facilities";
import {
  addFacilityAction,
  decideFacilityMaintenanceAction,
  recordFacilityMaintenanceAction,
  updateFacilityAction
} from "@/app/actions";
import { describeCapacity, describeExtent } from "@/lib/facility-metrics";
import { label, shortDate, today } from "@/lib/format";
import { statusTone } from "@/lib/status";

export const dynamic = "force-dynamic";

const FACILITY_TYPES = [
  "LAND_PARCEL",
  "ZONE",
  "POND",
  "HUTCHERY",
  "KENNEL",
  "SHED",
  "FEED_MILL",
  "STORE",
  "OFFICE",
  "OTHER"
] as const;

const STATUSES = ["OPERATIONAL", "UNDER_MAINTENANCE", "DECOMMISSIONED"] as const;
const MAINTENANCE_KINDS = ["INSPECTION", "REPAIR", "UPGRADE", "CLEANING"] as const;

export default async function FacilitiesPage({
  searchParams
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const actor = await requirePageActor("ops:read");
  const { ok, error } = await searchParams;
  const canWrite = hasCapability(actor, "ops:write");
  const canVerify = hasCapability(actor, "asset:verify");

  const [divisions, register, queue] = await Promise.all([
    listDivisions(actor),
    listFacilityRegister(actor),
    listMaintenanceQueue(actor, { limit: 40 })
  ]);
  const pending = queue.filter((record) => record.verification === "PENDING");

  return (
    <AppShell
      actor={actor}
      eyebrow="Operations · Land & facilities"
      title="Land & facilities"
      subtitle="The site register: land parcels, structures, their state and the work recorded against them."
      crumbs={[{ href: "/operations", label: "Operations" }, { label: "Land & facilities" }]}
    >
      <Notice ok={ok} error={error} />

      <div className="kpi-strip">
        <div className="kpi">
          <span className="label">Facilities recorded</span>
          <span className="value">{register.summary.facilities}</span>
          <span className="hint">{register.summary.landParcels} land parcel(s)</span>
        </div>
        <div className="kpi">
          <span className="label">In service</span>
          <span className="value">{register.summary.operational}</span>
          <span className="hint">
            {register.summary.underMaintenance} under maintenance · {register.summary.decommissioned} decommissioned
          </span>
        </div>
        <div className="kpi">
          <span className="label">Land measured</span>
          <span className="value">{register.summary.areaKnownHectares.toFixed(2)}</span>
          <span className="hint">ha recorded · {register.summary.areaUnknownCount} unmeasured</span>
        </div>
        <div className="kpi">
          <span className="label">Awaiting decision</span>
          <span className="value">{pending.length}</span>
          <span className="hint">maintenance record(s) not yet confirmed</span>
        </div>
      </div>

      {register.summary.areaUnknownCount > 0 || register.summary.capacityUnknownCount > 0 ? (
        <div className="alert warn">
          <strong>Unknown is not zero.</strong> {register.summary.areaUnknownCount} facility record(s) have no
          recorded area and {register.summary.capacityUnknownCount} have no recorded capacity. They are excluded
          from the totals above rather than counted as 0.
          {Object.keys(register.summary.capacityByUnit).length > 1
            ? " Capacities in different units are reported separately because they are not comparable."
            : ""}
        </div>
      ) : null}

      <Section
        title="Site register"
        hint="A facility is the place records attach to. Ponds and structures stay one register so the site inventory cannot split in two."
      >
        <div className="card scroll">
          {register.facilities.length === 0 ? (
            <EmptyState title="No facility recorded">
              Record the first land parcel or structure so stock, animals and work can be attached to it.
            </EmptyState>
          ) : (
            <table className="table responsive">
              <thead>
                <tr>
                  <th>Facility</th>
                  <th>Type</th>
                  <th>Area</th>
                  <th>Capacity</th>
                  <th>Holds</th>
                  <th>Last maintenance</th>
                  <th>State</th>
                </tr>
              </thead>
              <tbody>
                {register.facilities.map((facility) => (
                  <tr key={facility.id}>
                    <td data-label="Facility">
                      <strong>{facility.name}</strong>
                      <div className="muted">
                        {facility.divisionName}
                        {facility.parentName ? ` · inside ${facility.parentName}` : ""}
                      </div>
                    </td>
                    <td data-label="Type">{facility.facilityType ? label(facility.facilityType) : "—"}</td>
                    <td data-label="Area">{describeExtent(facility.areaHectares)}</td>
                    <td data-label="Capacity">{describeCapacity(facility.nominalCapacity, facility.capacityUnit)}</td>
                    <td data-label="Holds">
                      {facility.unitCount} unit(s) · {facility.animalCount} animal(s) · {facility.assetCount} asset(s)
                    </td>
                    <td data-label="Last maintenance">
                      {facility.lastMaintenance ? (
                        <>
                          {shortDate(facility.lastMaintenance.performedAt)}
                          <div className="muted">
                            {label(facility.lastMaintenance.kind)}
                            {facility.pendingMaintenance > 0 ? ` · ${facility.pendingMaintenance} undecided` : ""}
                          </div>
                        </>
                      ) : (
                        "Never recorded"
                      )}
                    </td>
                    <td data-label="State">
                      <Badge tone={statusTone(facility.status)}>{label(facility.status)}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Section>

      {canWrite ? (
        <Section title="Record work" hint="Every write is audited against your account and its division.">
          <div className="grid two">
            <Detail id="add-facility" summary="Record a land parcel or structure">
              <form action={addFacilityAction}>
                <label htmlFor="facilityDivision">Division</label>
                <select id="facilityDivision" name="divisionId" defaultValue={divisions[0]?.id} required>
                  {divisions.map((division) => (
                    <option key={division.id} value={division.id}>
                      {division.name}
                    </option>
                  ))}
                </select>
                <label htmlFor="facilityName">Name</label>
                <input id="facilityName" name="name" required maxLength={80} />
                <div className="form-grid two">
                  <div>
                    <label htmlFor="facilityType">Type</label>
                    <select id="facilityType" name="facilityType" defaultValue="">
                      <option value="">—</option>
                      {FACILITY_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {label(type)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="facilityParent">Inside (optional)</label>
                    <select id="facilityParent" name="parentId" defaultValue="">
                      <option value="">— standalone —</option>
                      {register.facilities.map((facility) => (
                        <option key={facility.id} value={facility.id}>
                          {facility.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="form-grid two">
                  <div>
                    <label htmlFor="facilityArea">Area (hectares, optional)</label>
                    <input
                      id="facilityArea"
                      name="areaHectares"
                      type="number"
                      step="0.0001"
                      min={0}
                      inputMode="decimal"
                    />
                  </div>
                  <div>
                    <label htmlFor="facilityCapacity">Capacity (optional)</label>
                    <input
                      id="facilityCapacity"
                      name="nominalCapacity"
                      type="number"
                      step="1"
                      min={0}
                      inputMode="numeric"
                    />
                  </div>
                </div>
                <label htmlFor="facilityCapacityUnit">Capacity unit (required with a capacity)</label>
                <input id="facilityCapacityUnit" name="capacityUnit" maxLength={20} placeholder="birds, bags, tonnes" />
                <label htmlFor="facilityNotes">Notes</label>
                <input id="facilityNotes" name="notes" maxLength={500} />
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Record facility
                </button>
              </form>
            </Detail>

            <Detail id="record-maintenance" summary="Record maintenance or an inspection">
              <form action={recordFacilityMaintenanceAction}>
                <label htmlFor="maintenanceFacility">Facility</label>
                <select id="maintenanceFacility" name="facilityId" required>
                  {register.facilities.map((facility) => (
                    <option key={facility.id} value={facility.id}>
                      {facility.name}
                    </option>
                  ))}
                </select>
                <div className="form-grid two">
                  <div>
                    <label htmlFor="maintenanceKind">Work</label>
                    <select id="maintenanceKind" name="kind" defaultValue="INSPECTION">
                      {MAINTENANCE_KINDS.map((kind) => (
                        <option key={kind} value={kind}>
                          {label(kind)}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="maintenanceDate">Performed</label>
                    <input id="maintenanceDate" name="performedAt" type="date" defaultValue={today()} required />
                  </div>
                </div>
                <label htmlFor="maintenanceSummary">What was done</label>
                <input id="maintenanceSummary" name="summary" required maxLength={500} />
                <label htmlFor="maintenanceSource">Source of the record (optional)</label>
                <input
                  id="maintenanceSource"
                  name="sourceRef"
                  maxLength={200}
                  placeholder="field note, invoice, WhatsApp report"
                />
                <p className="muted" style={{ marginTop: 8, marginBottom: 0 }}>
                  A recorded entry stays <strong>pending</strong> until management confirms it. Writing it down does
                  not verify it.
                </p>
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Record maintenance
                </button>
              </form>
            </Detail>
          </div>
        </Section>
      ) : null}

      <Section
        title="Maintenance queue"
        hint="Recorded work enters as pending. Only management can confirm it, and an evidence reference is required."
      >
        {queue.length === 0 ? (
          <EmptyState title="No maintenance recorded">
            Inspections and repairs appear here with their evidence state.
          </EmptyState>
        ) : (
          <ul className="list">
            {queue.map((record) => (
              <li key={record.id}>
                <div>
                  <span className="title">
                    {record.facilityName} · {label(record.kind)}
                  </span>
                  <div className="muted">
                    {shortDate(record.performedAt)} · {record.divisionName} · {record.summary}
                    {record.sourceRef ? ` · source: ${record.sourceRef}` : ""}
                  </div>
                  {canVerify && record.verification === "PENDING" ? (
                    <form action={decideFacilityMaintenanceAction} className="form-grid two" style={{ marginTop: 8 }}>
                      <input type="hidden" name="facilityId" value={record.facilityId} />
                      <input type="hidden" name="maintenanceId" value={record.id} />
                      <div>
                        <label htmlFor={`decision-${record.id}`}>Decision</label>
                        <select id={`decision-${record.id}`} name="verification" defaultValue="VERIFIED">
                          <option value="VERIFIED">Confirm</option>
                          <option value="DISPUTED">Dispute</option>
                        </select>
                      </div>
                      <div>
                        <label htmlFor={`evidence-${record.id}`}>Evidence reference</label>
                        <input id={`evidence-${record.id}`} name="evidenceRef" required maxLength={200} />
                      </div>
                      <div>
                        <button className="btn small" type="submit">
                          Record decision
                        </button>
                      </div>
                    </form>
                  ) : null}
                </div>
                <Badge tone={statusTone(record.verification)}>{label(record.verification)}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Section>

      {canWrite && register.facilities.length > 0 ? (
        <Section
          title="Change a facility"
          hint="Retiring a facility that still holds units, animals or sub-facilities is refused."
        >
          <div className="card">
            <form action={updateFacilityAction} className="form-grid two">
              <div>
                <label htmlFor="updateFacilityId">Facility</label>
                <select id="updateFacilityId" name="facilityId" required>
                  {register.facilities.map((facility) => (
                    <option key={facility.id} value={facility.id}>
                      {facility.name} ({label(facility.status)})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="updateStatus">State</label>
                <select id="updateStatus" name="status" defaultValue="">
                  <option value="">— unchanged —</option>
                  {STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {label(status)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="updateArea">Area (hectares)</label>
                <input id="updateArea" name="areaHectares" type="number" step="0.0001" min={0} inputMode="decimal" />
              </div>
              <div>
                <label htmlFor="updateCapacity">Capacity</label>
                <input
                  id="updateCapacity"
                  name="nominalCapacity"
                  type="number"
                  step="1"
                  min={0}
                  inputMode="numeric"
                />
              </div>
              <div>
                <label htmlFor="updateCapacityUnit">Capacity unit</label>
                <input id="updateCapacityUnit" name="capacityUnit" maxLength={20} />
              </div>
              <div>
                <button className="btn" type="submit">
                  Save change
                </button>
              </div>
            </form>
          </div>
        </Section>
      ) : null}
    </AppShell>
  );
}
