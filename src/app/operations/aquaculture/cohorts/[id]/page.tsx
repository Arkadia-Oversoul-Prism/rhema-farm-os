import Link from "next/link";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { Notice } from "@/components/Notice";
import { Badge, EmptyState, Section } from "@/components/ui";
import { AquacultureForms } from "@/components/aquaculture/AquacultureForms";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { getCohortDetail, isActiveCycle } from "@/lib/services/aquaculture";
import { ApiError } from "@/lib/errors";
import { label, shortDate } from "@/lib/format";
import { statusTone } from "@/lib/status";

export const dynamic = "force-dynamic";

function shortDateTime(value: Date | string | null | undefined): string {
  if (!value) return "—";
  const date = typeof value === "string" ? new Date(value) : value;
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)}`;
}

export default async function CohortPage({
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

  const cohort = await getCohortDetail(actor, id).catch((cause) => {
    if (cause instanceof ApiError && cause.status === 404) return null;
    throw cause;
  });
  if (!cohort) notFound();

  const cycle = cohort.cycle;
  const unit = cycle.unit;
  const active = isActiveCycle(cycle);
  const difference = cohort.currentQuantity - cohort.quantity;
  const openIncidents = cohort.incidents.filter((incident) => incident.status !== "RESOLVED");
  const latestInspection = cohort.inspections[0];
  const latestFeeding = cohort.feedingEvents[0];

  const unitOption = {
    id: unit.id,
    name: unit.name,
    divisionId: unit.divisionId,
    activeCycles: active
      ? [
          {
            id: cycle.id,
            name: cycle.name,
            cohorts: [{ id: cohort.id, label: cohort.label, currentQuantity: cohort.currentQuantity }]
          }
        ]
      : []
  };
  const cohortOptions = [
    {
      id: cohort.id,
      label: cohort.label,
      currentQuantity: cohort.currentQuantity,
      unitId: unit.id,
      unitName: unit.name,
      cycleId: cycle.id,
      cycleName: cycle.name
    }
  ];
  const incidents = cohort.incidents.map((incident) => ({
    id: incident.id,
    type: incident.type,
    status: incident.status,
    unitName: unit.name
  }));

  return (
    <AppShell
      actor={actor}
      eyebrow={`${unit.name} · ${cycle.name}`}
      title={cohort.label}
      subtitle="A single cohort with its quantities, inspections, feeding, mortality, recounts and interventions."
      crumbs={[
        { href: "/operations", label: "Operations" },
        { href: "/operations/aquaculture", label: "Aquaculture" },
        { href: `/operations/aquaculture/units/${unit.id}`, label: unit.name },
        { label: cohort.label }
      ]}
    >
      <Notice ok={ok} error={error} />

      {active ? null : (
        <div className="alert warn">
          <strong>Historical cohort.</strong> Its balance is preserved for the record, but it is not current stock and
          cannot receive new operational entries.
        </div>
      )}

      <div className="kpi-strip">
        <div className="kpi">
          <span className="label">Current quantity</span>
          <span className="value">{cohort.currentQuantity.toLocaleString("en-NG")}</span>
          <span className="hint">Recorded balance</span>
        </div>
        <div className="kpi">
          <span className="label">Original quantity</span>
          <span className="value">{cohort.quantity.toLocaleString("en-NG")}</span>
          <span className="hint">At stocking</span>
        </div>
        <div className="kpi">
          <span className="label">Change</span>
          <span className="value">{difference >= 0 ? `+${difference}` : difference}</span>
          <span className="hint">Current minus original</span>
        </div>
        <div className="kpi">
          <span className="label">Stage</span>
          <span className="value" style={{ fontSize: 20 }}>{label(cohort.stage)}</span>
          <span className="hint">{cohort.avgWeightG ? `avg ${Number(cohort.avgWeightG)} g` : "average weight not recorded"}</span>
        </div>
      </div>

      <div className="card">
        <div className="kv-grid">
          <div>
            <dt>Unit</dt>
            <dd>
              <Link href={`/operations/aquaculture/units/${unit.id}`}>{unit.name}</Link> · {label(unit.type)}
            </dd>
          </div>
          <div>
            <dt>Cycle</dt>
            <dd>
              {cycle.name} · {label(cycle.status)}
            </dd>
          </div>
          <div>
            <dt>Stocked</dt>
            <dd>{shortDate(cohort.stockedAt)}</dd>
          </div>
          <div>
            <dt>Division</dt>
            <dd>{unit.division.name}</dd>
          </div>
          <div>
            <dt>Latest inspection</dt>
            <dd>
              {latestInspection ? (
                <span className={latestInspection.mortalityCount > 0 ? "badge red" : "badge ok"}>
                  {latestInspection.mortalityCount > 0
                    ? `${latestInspection.mortalityCount} dead · ${shortDateTime(latestInspection.inspectedAt)}`
                    : `zero mortality · ${shortDateTime(latestInspection.inspectedAt)}`}
                </span>
              ) : (
                <span className="badge warn">No documented inspection</span>
              )}
            </dd>
          </div>
          <div>
            <dt>Latest feeding</dt>
            <dd>
              {latestFeeding
                ? `${Number(latestFeeding.quantity)} ${latestFeeding.quantityUnit} · ${shortDateTime(latestFeeding.fedAt)}`
                : "—"}
            </dd>
          </div>
        </div>
        {cohort.notes ? <p className="muted">{cohort.notes}</p> : null}
      </div>

      {openIncidents.length > 0 ? (
        <Section title="Open incidents">
          <div className="stack">
            {openIncidents.map((incident) => (
              <div className="card" key={incident.id}>
                <div className="spread">
                  <div>
                    <strong>{label(incident.type)}</strong>
                    <div className="muted">Started {shortDateTime(incident.startedAt)}</div>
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
                <p className="muted-sm">Resolve from the unit or aquaculture overview; the evidence stays attached.</p>
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      <div className="grid two">
        <div className="card">
          <div className="between">
            <h3 className="mt-0">Inspections</h3>
            <span className="muted-sm">{cohort.inspections.length} recorded</span>
          </div>
          {cohort.inspections.length === 0 ? (
            <p className="empty">No documented inspection. Zero mortality must be recorded explicitly.</p>
          ) : (
            <ul className="list tight">
              {cohort.inspections.slice(0, 8).map((inspection) => (
                <li key={inspection.id}>
                  <div>
                    <span className="title">{shortDateTime(inspection.inspectedAt)}</span>
                    {inspection.notes ? <div className="muted">{inspection.notes}</div> : null}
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
            <h3 className="mt-0">Feeding events</h3>
            <span className="muted-sm">{cohort.feedingEvents.length} recorded</span>
          </div>
          {cohort.feedingEvents.length === 0 ? (
            <p className="empty">No feeding event recorded.</p>
          ) : (
            <ul className="list tight">
              {cohort.feedingEvents.slice(0, 8).map((event) => (
                <li key={event.id}>
                  <div>
                    <span className="title">{event.feedType}</span>
                    <div className="muted">
                      {shortDateTime(event.fedAt)} · {Number(event.quantity)} {event.quantityUnit}
                      {event.reason ? ` · ${event.reason}` : ""}
                    </div>
                  </div>
                  <Badge tone={event.status === "NOT_FED" ? "danger" : event.status === "PARTIAL" ? "warn" : "ok"}>
                    {label(event.status)}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="card">
          <div className="between">
            <h3 className="mt-0">Mortality records</h3>
            <span className="muted-sm">{cohort.mortality.length} recorded</span>
          </div>
          {cohort.mortality.length === 0 ? (
            <p className="empty">No mortality record.</p>
          ) : (
            <ul className="list tight">
              {cohort.mortality.slice(0, 8).map((record) => (
                <li key={record.id}>
                  <div>
                    <span className="title">{record.quantity} fish</span>
                    <div className="muted">
                      {shortDate(record.occurredAt)}
                      {record.cause ? ` · ${record.cause}` : ""}
                      {record.inspectionId ? " · linked to inspection" : ""}
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="card">
          <div className="between">
            <h3 className="mt-0">Recounts</h3>
            <span className="muted-sm">{cohort.recounts.length} recorded</span>
          </div>
          {cohort.recounts.length === 0 ? (
            <p className="empty">No recount recorded.</p>
          ) : (
            <ul className="list tight">
              {cohort.recounts.slice(0, 8).map((recount) => (
                <li key={recount.id}>
                  <div>
                    <span className="title">
                      {recount.previousQuantity} → {recount.resultingQuantity}
                    </span>
                    <div className="muted">
                      {shortDateTime(recount.recountedAt)}
                      {recount.reason ? ` · ${recount.reason}` : ""}
                    </div>
                  </div>
                  <Badge tone={recount.method === "VERIFIED_COUNT" ? "ok" : "warn"}>{label(recount.method)}</Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <Section title="Treatments and interventions">
        <div className="card">
          {cohort.treatments.length === 0 ? (
            <p className="empty">No treatment recorded.</p>
          ) : (
            <ul className="list tight">
              {cohort.treatments.map((treatment) => (
                <li key={treatment.id}>
                  <div>
                    <span className="title">{treatment.name}</span>
                    <div className="muted">
                      {shortDateTime(treatment.startedAt)}
                      {treatment.endedAt ? ` → ${shortDateTime(treatment.endedAt)}` : ""}
                      {treatment.activeIngredient ? ` · ${treatment.activeIngredient}` : ""}
                      {treatment.doseAmount ? ` · dose ${Number(treatment.doseAmount)} ${treatment.doseUnit ?? ""}` : ""}
                      {treatment.concentration
                        ? ` · ${Number(treatment.concentration)} ${treatment.concentrationUnit ?? ""}`
                        : ""}
                    </div>
                    <div className="muted">
                      {treatment.reason}
                      {treatment.incident ? ` · linked incident: ${label(treatment.incident.type)}` : ""}
                    </div>
                  </div>
                  {treatment.withdrawalUntil ? (
                    <Badge tone="warn">withdraw to {shortDate(treatment.withdrawalUntil)}</Badge>
                  ) : (
                    <Badge tone="info">recorded</Badge>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </Section>

      {cohort.orderItems.length > 0 ? (
        <Section title="Linked sales">
          <div className="card">
            <ul className="list tight">
              {cohort.orderItems.map((item) => (
                <li key={item.id}>
                  <div>
                    <span className="title">{item.order.orderNumber}</span>
                    <div className="muted">
                      {Number(item.quantity)} × {item.description}
                    </div>
                  </div>
                  <Badge tone={statusTone(item.order.status)}>{label(item.order.status)}</Badge>
                </li>
              ))}
            </ul>
          </div>
        </Section>
      ) : null}

      {active && canWrite ? (
        <Section title="Record for this cohort" id="cohort-actions">
          <AquacultureForms
            units={[unitOption]}
            cohorts={cohortOptions}
            incidents={incidents}
            canWrite={canWrite}
            returnTo={`/operations/aquaculture/cohorts/${cohort.id}`}
            fixedUnit={{ id: unit.id, name: unit.name }}
            fixedCohort={{ id: cohort.id, label: cohort.label, cycleId: cycle.id, unitId: unit.id }}
          />
        </Section>
      ) : null}

      {!active ? (
        <EmptyState title="Historical record only">
          This cohort belongs to a cycle that is no longer running. Its balance is not current stock.
        </EmptyState>
      ) : null}
    </AppShell>
  );
}
