import Link from "next/link";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/AppShell";
import { Detail } from "@/components/Detail";
import { Notice } from "@/components/Notice";
import { Badge, EmptyState, Section } from "@/components/ui";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { getAnimal } from "@/lib/services/animals";
import { addHealthAction } from "@/app/actions";
import { ApiError } from "@/lib/errors";
import { label, money, shortDate, today } from "@/lib/format";
import { statusTone } from "@/lib/status";

export const dynamic = "force-dynamic";

function shortDateTime(value: Date | string | null | undefined): string {
  if (!value) return "—";
  const date = typeof value === "string" ? new Date(value) : value;
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)}`;
}

export default async function AnimalPage({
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

  const animal = await getAnimal(actor, id).catch((cause) => {
    if (cause instanceof ApiError && cause.status === 404) return null;
    throw cause;
  });
  if (!animal) notFound();

  const isDog = animal.species === "DOG";
  const backHref = isDog ? "/operations/canine" : "/operations/rabbitry";
  const backLabel = isDog ? "Canine" : "Rabbitry";
  const parentage = [
    animal.sire ? { role: "Sire", animal: animal.sire } : null,
    animal.dam ? { role: "Dam", animal: animal.dam } : null
  ].filter((item): item is { role: string; animal: { id: string; tag: string; name: string | null } } => item !== null);

  const offspring = [
    ...animal.siredOffspring.map((child) => ({ ...child, role: "Sired" })),
    ...animal.damOffspring.map((child) => ({ ...child, role: "Dam" }))
  ];

  return (
    <AppShell
      actor={actor}
      eyebrow={`${label(animal.species)} · ${animal.division.name}`}
      title={animal.name ?? animal.tag}
      subtitle={`Tag ${animal.tag}${animal.breed ? ` · ${animal.breed.name}` : ""}${animal.dateOfBirth ? ` · born ${shortDate(animal.dateOfBirth)}` : ""}`}
      crumbs={[
        { href: "/operations", label: "Operations" },
        { href: backHref, label: backLabel },
        { label: animal.name ?? animal.tag }
      ]}
    >
      <Notice ok={ok} error={error} />

      <div className="row mb-1">
        <Link className="btn small secondary" href={backHref}>
          ← Back to {backLabel}
        </Link>
        <Badge tone={statusTone(animal.status)}>{label(animal.status)}</Badge>
        {animal.forSale ? <Badge tone="brass">for sale</Badge> : null}
        {animal.isBreedingStock ? <Badge tone="info">breeding stock</Badge> : null}
      </div>

      <div className="kpi-strip">
        <div className="kpi">
          <span className="label">Ownership</span>
          <span className="value" style={{ fontSize: 18 }}>{label(animal.ownerType)}</span>
          <span className="hint">{animal.ownerName ?? "Owner name not recorded"}</span>
        </div>
        <div className="kpi">
          <span className="label">Custodian</span>
          <span className="value" style={{ fontSize: 18 }}>{animal.custodianName ?? "—"}</span>
          <span className="hint">{animal.location?.name ?? "Location not recorded"}</span>
        </div>
        <div className="kpi">
          <span className="label">Price guide</span>
          <span className="value">{animal.price ? money(animal.price.toString()) : "—"}</span>
          <span className="hint">A guide only; the order records the sale.</span>
        </div>
        <div className="kpi">
          <span className="label">Health events</span>
          <span className="value">{animal.healthEvents.length}</span>
          <span className="hint">Recorded history, not a diagnosis</span>
        </div>
      </div>

      <div className="grid two">
        <div className="card">
          <h3 className="mt-0">Record</h3>
          <div className="kv-grid">
            <div>
              <dt>Tag</dt>
              <dd>{animal.tag}</dd>
            </div>
            <div>
              <dt>Breed</dt>
              <dd>{animal.breed?.name ?? "—"}</dd>
            </div>
            <div>
              <dt>Sex</dt>
              <dd>{label(animal.sex)}</dd>
            </div>
            <div>
              <dt>Date of birth</dt>
              <dd>{animal.dateOfBirth ? shortDate(animal.dateOfBirth) : "—"}</dd>
            </div>
            <div>
              <dt>Division</dt>
              <dd>{animal.division.name}</dd>
            </div>
            <div>
              <dt>Location</dt>
              <dd>{animal.location?.name ?? "—"}</dd>
            </div>
            <div>
              <dt>Ownership</dt>
              <dd>
                {label(animal.ownerType)}
                {animal.ownerName ? ` · ${animal.ownerName}` : ""}
              </dd>
            </div>
            <div>
              <dt>Custodian</dt>
              <dd>{animal.custodianName ?? "—"}</dd>
            </div>
          </div>
          {animal.notes ? <p className="muted">{animal.notes}</p> : null}
        </div>

        <div className="card">
          <h3 className="mt-0">Parentage and litters</h3>
          {parentage.length === 0 ? (
            <p className="empty">No parent recorded.</p>
          ) : (
            <ul className="list tight">
              {parentage.map((item) => (
                <li key={item.role}>
                  <div>
                    <span className="title">{item.role}</span>
                    <div className="muted">
                      <Link href={`/operations/animals/${item.animal.id}`}>
                        {item.animal.name ?? item.animal.tag}
                      </Link>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {animal.litter ? (
            <div className="mt-1">
              <div className="muted-sm">Litter</div>
              <div>
                Born {shortDate(animal.litter.bornAt)} · {animal.litter.bornAlive} born alive ·{" "}
                {animal.litter.totalBorn} total
              </div>
            </div>
          ) : null}
          {offspring.length > 0 ? (
            <div className="mt-2">
              <div className="muted-sm">Recorded offspring</div>
              <div className="row mt-1">
                {offspring.map((child) => (
                  <Link key={`${child.role}-${child.id}`} className="chip" href={`/operations/animals/${child.id}`}>
                    {child.name ?? child.tag}
                  </Link>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      <Section title="Health history" hint="Recorded observations and interventions. This product does not diagnose.">
        <div className="card">
          {animal.healthEvents.length === 0 ? (
            <EmptyState title="No health event recorded">Record a check-up, treatment or vaccination when it happens.</EmptyState>
          ) : (
            <ul className="timeline">
              {animal.healthEvents.map((event) => (
                <li key={event.id}>
                  <div className="t-title">{label(event.type)}</div>
                  <div className="t-meta">
                    {shortDateTime(event.occurredAt)}
                    {event.treatment ? ` · ${event.treatment}` : ""}
                    {event.vetName ? ` · ${event.vetName}` : ""}
                  </div>
                  <div>{event.description}</div>
                  {event.cost ? <div className="muted">Cost {money(event.cost.toString())}</div> : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </Section>

      <div className="grid two">
        <Section title="Movement history">
          <div className="card">
            {animal.movements.length === 0 ? (
              <p className="empty">No movement recorded.</p>
            ) : (
              <ul className="list tight">
                {animal.movements.map((movement) => (
                  <li key={movement.id}>
                    <div>
                      <span className="title">{movement.reason}</span>
                      <div className="muted">
                        {shortDateTime(movement.occurredAt)}
                        {movement.notes ? ` · ${movement.notes}` : ""}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Section>

        <Section title="Linked sales">
          <div className="card">
            {animal.orderItems.length === 0 ? (
              <p className="empty">No order linked to this animal.</p>
            ) : (
              <ul className="list tight">
                {animal.orderItems.map((item) => (
                  <li key={item.id}>
                    <div>
                      <span className="title">
                        <Link href={`/sales/orders/${item.order.id}`}>{item.order.orderNumber}</Link>
                      </span>
                      <div className="muted">{item.description}</div>
                    </div>
                    <Badge tone={statusTone(item.order.status)}>{label(item.order.status)}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Section>
      </div>

      {canWrite ? (
        <Section title="Record a health event">
          <div className="card">
            <Detail id="animal-health" summary="Add a health observation or intervention" defaultOpen>
              <form action={addHealthAction}>
                <input type="hidden" name="returnTo" value={`/operations/animals/${animal.id}`} />
                <input type="hidden" name="animalId" value={animal.id} />
                <div className="form-grid two">
                  <div>
                    <label htmlFor="healthType">Type</label>
                    <select id="healthType" name="type" defaultValue="CHECKUP">
                      <option value="CHECKUP">Check-up</option>
                      <option value="TREATMENT">Treatment</option>
                      <option value="VACCINATION">Vaccination</option>
                      <option value="ILLNESS">Illness observed</option>
                      <option value="INJURY">Injury observed</option>
                      <option value="DEWORMING">Deworming</option>
                      <option value="OTHER">Other</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="healthDate">Date</label>
                    <input id="healthDate" name="occurredAt" type="date" defaultValue={today()} />
                  </div>
                  <div>
                    <label htmlFor="healthTreatment">Treatment given</label>
                    <input id="healthTreatment" name="treatment" maxLength={200} />
                  </div>
                  <div>
                    <label htmlFor="healthVet">Vet or attendant</label>
                    <input id="healthVet" name="vetName" maxLength={120} />
                  </div>
                  <div>
                    <label htmlFor="healthCost">Cost (₦, optional)</label>
                    <input id="healthCost" name="cost" type="number" min={0} step="0.01" inputMode="decimal" />
                  </div>
                </div>
                <label htmlFor="healthDescription">What was observed or done</label>
                <textarea id="healthDescription" name="description" required />
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save health event
                </button>
              </form>
            </Detail>
          </div>
        </Section>
      ) : null}
    </AppShell>
  );
}
