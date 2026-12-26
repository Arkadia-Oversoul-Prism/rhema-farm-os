import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { AnimalDirectory } from "@/components/AnimalDirectory";
import { Detail } from "@/components/Detail";
import { Notice } from "@/components/Notice";
import { Badge, EmptyState, Section } from "@/components/ui";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import { listAnimalGroups, listAnimals, listBreedingEvents } from "@/lib/services/animals";
import { addAnimalAction, addBreedingAction, addGroupAction, addHealthAction, addLitterAction } from "@/app/actions";
import { label, shortDate, today } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function RabbitryPage({
  searchParams
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const actor = await requirePageActor("ops:read");
  const { ok, error } = await searchParams;
  const divisions = await listDivisions(actor);
  const division = divisions.find((item) => /rabbit/i.test(item.name)) ?? divisions[0];
  const canWrite = hasCapability(actor, "ops:write");

  const [rabbits, groups, breedings] = await Promise.all([
    listAnimals(actor, { species: "RABBIT", limit: 200 }),
    listAnimalGroups(actor, division?.id),
    listBreedingEvents(actor, division?.id)
  ]);

  const available = rabbits.filter((rabbit) => rabbit.status === "AVAILABLE" && rabbit.forSale);
  const breedingStock = rabbits.filter((rabbit) => rabbit.isBreedingStock);

  return (
    <AppShell
      actor={actor}
      eyebrow="Operations · Rabbitry"
      title="Rabbitry"
      subtitle="Individual breeders, grower groups, litters and ownership."
      crumbs={[{ href: "/operations", label: "Operations" }, { label: "Rabbitry" }]}
      actions={
        canWrite ? (
          <Link className="btn small" href="#register-rabbit">
            Register a rabbit
          </Link>
        ) : undefined
      }
    >
      <Notice ok={ok} error={error} />

      <div className="kpi-strip">
        <div className="kpi">
          <span className="label">Rabbits on record</span>
          <span className="value">{rabbits.length}</span>
          <span className="hint">Individual animals</span>
        </div>
        <div className="kpi">
          <span className="label">Available for sale</span>
          <span className="value">{available.length}</span>
          <span className="hint">Marked for sale and available</span>
        </div>
        <div className="kpi">
          <span className="label">Breeding stock</span>
          <span className="value">{breedingStock.length}</span>
          <span className="hint">Breeders kept as individuals</span>
        </div>
        <div className="kpi">
          <span className="label">Group stock</span>
          <span className="value">{groups.reduce((total, group) => total + group.count, 0)}</span>
          <span className="hint">{groups.length} group record(s)</span>
        </div>
      </div>

      <Section title="Rabbits" hint="Open a rabbit for ownership, parentage and health history.">
        <div className="card">
          <AnimalDirectory animals={rabbits} emptyTitle="No rabbit recorded yet" />
        </div>
      </Section>

      <Section title="Group stock" hint="Groups are grower stock, not individual animals.">
        <div className="card">
          {groups.length === 0 ? <p className="empty">No group stock recorded.</p> : null}
          {groups.map((group) => (
            <div className="spread" key={group.id} style={{ padding: "8px 0", borderBottom: "1px solid var(--line)" }}>
              <div>
                <span className="title">{group.label}</span>
                <div className="muted">
                  {group.count} animals · {group.division.name}
                  {group.avgWeightKg ? ` · avg ${Number(group.avgWeightKg)} kg` : ""}
                </div>
              </div>
              <div className="row">
                {group.availableForSale ? <Badge tone="ok">for sale</Badge> : <Badge tone="outline">not for sale</Badge>}
                {group.pricePerUnit ? <Badge tone="brass">₦{Number(group.pricePerUnit).toLocaleString("en-NG")}</Badge> : null}
              </div>
            </div>
          ))}

          {canWrite && division ? (
            <Detail id="group-stock" summary="Add group stock">
              <form action={addGroupAction}>
                <input type="hidden" name="returnTo" value="/operations/rabbitry" />
                <input type="hidden" name="species" value="RABBIT" />
                <input type="hidden" name="divisionId" value={division.id} />
                <label htmlFor="label">Group label</label>
                <input id="label" name="label" required maxLength={80} />
                <div className="form-grid two">
                  <div>
                    <label htmlFor="count">Number of animals</label>
                    <input id="count" name="count" type="number" min={0} required inputMode="numeric" />
                  </div>
                  <div>
                    <label htmlFor="avgWeightKg">Average weight (kg)</label>
                    <input id="avgWeightKg" name="avgWeightKg" type="number" min={0} step="0.01" inputMode="decimal" />
                  </div>
                </div>
                <label htmlFor="pricePerUnit">Price per animal (₦)</label>
                <input id="pricePerUnit" name="pricePerUnit" type="number" min={0} step="0.01" inputMode="decimal" />
                <div className="check-row">
                  <label>
                    <input type="checkbox" name="availableForSale" /> Available for sale
                  </label>
                </div>
                <button className="btn" type="submit">
                  Save group
                </button>
              </form>
            </Detail>
          ) : null}
        </div>
      </Section>

      {canWrite && division ? (
        <Section title="Register and record">
          <div className="card">
            <Detail id="register-rabbit" summary="Register a rabbit" defaultOpen>
              <form action={addAnimalAction}>
                <input type="hidden" name="returnTo" value="/operations/rabbitry" />
                <input type="hidden" name="species" value="RABBIT" />
                <input type="hidden" name="divisionId" value={division.id} />
                <div className="form-grid two">
                  <div>
                    <label htmlFor="tag">Tag or ear number</label>
                    <input id="tag" name="tag" required maxLength={40} />
                  </div>
                  <div>
                    <label htmlFor="name">Name (optional)</label>
                    <input id="name" name="name" maxLength={80} />
                  </div>
                  <div>
                    <label htmlFor="breedName">Breed</label>
                    <input id="breedName" name="breedName" placeholder="e.g. New Zealand White" maxLength={60} />
                  </div>
                  <div>
                    <label htmlFor="sex">Sex</label>
                    <select id="sex" name="sex" defaultValue="UNKNOWN">
                      <option value="FEMALE">Female</option>
                      <option value="MALE">Male</option>
                      <option value="UNKNOWN">Unknown</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="dateOfBirth">Date of birth</label>
                    <input id="dateOfBirth" name="dateOfBirth" type="date" />
                  </div>
                  <div>
                    <label htmlFor="status">Status</label>
                    <select id="status" name="status" defaultValue="AVAILABLE">
                      <option value="AVAILABLE">Available</option>
                      <option value="BREEDING">Breeding</option>
                      <option value="GROWER">Grower</option>
                      <option value="QUARANTINE">Quarantine</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="price">Price (₦)</label>
                    <input id="price" name="price" type="number" min={0} step="0.01" inputMode="decimal" />
                  </div>
                  <div>
                    <label htmlFor="ownerType">Ownership</label>
                    <select id="ownerType" name="ownerType" defaultValue="UNKNOWN">
                      <option value="UNKNOWN">Not yet verified</option>
                      <option value="COMPANY">Company</option>
                      <option value="INDIVIDUAL">Individual</option>
                      <option value="FAMILY">Family</option>
                      <option value="CHURCH">Church</option>
                      <option value="SHARED">Shared</option>
                      <option value="RENTAL">Rented</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="ownerName">Owner name</label>
                    <input id="ownerName" name="ownerName" maxLength={120} />
                  </div>
                  <div>
                    <label htmlFor="custodianName">Custodian</label>
                    <input id="custodianName" name="custodianName" maxLength={120} />
                  </div>
                </div>
                <label htmlFor="notes">Notes</label>
                <textarea id="notes" name="notes" />
                <div className="check-row">
                  <label>
                    <input type="checkbox" name="forSale" /> Available for sale
                  </label>
                  <label>
                    <input type="checkbox" name="isBreedingStock" /> Breeding stock
                  </label>
                </div>
                <button className="btn" type="submit">
                  Save rabbit
                </button>
              </form>
            </Detail>

            <Detail id="rabbitry-breeding" summary="Record a breeding event">
              <form action={addBreedingAction}>
                <input type="hidden" name="returnTo" value="/operations/rabbitry" />
                <input type="hidden" name="species" value="RABBIT" />
                <input type="hidden" name="divisionId" value={division.id} />
                <div className="form-grid two">
                  <div>
                    <label htmlFor="damId">Dam</label>
                    <select id="damId" name="damId" defaultValue="">
                      <option value="">Not recorded</option>
                      {rabbits.filter((rabbit) => rabbit.sex !== "MALE").map((rabbit) => (
                        <option key={rabbit.id} value={rabbit.id}>
                          {rabbit.tag}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="sireId">Sire</label>
                    <select id="sireId" name="sireId" defaultValue="">
                      <option value="">Not recorded</option>
                      {rabbits.filter((rabbit) => rabbit.sex !== "FEMALE").map((rabbit) => (
                        <option key={rabbit.id} value={rabbit.id}>
                          {rabbit.tag}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="occurredAt">Date</label>
                    <input id="occurredAt" name="occurredAt" type="date" defaultValue={today()} />
                  </div>
                  <div>
                    <label htmlFor="breedingStatus">Status</label>
                    <select id="breedingStatus" name="status" defaultValue="MATED">
                      <option value="PLANNED">Planned</option>
                      <option value="MATED">Mated</option>
                      <option value="PREGNANT">Pregnant</option>
                      <option value="BORN">Born</option>
                      <option value="FAILED">Failed</option>
                    </select>
                  </div>
                </div>
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save breeding event
                </button>
              </form>
            </Detail>

            <Detail id="rabbitry-litter" summary="Record a litter">
              <form action={addLitterAction}>
                <input type="hidden" name="returnTo" value="/operations/rabbitry" />
                <input type="hidden" name="divisionId" value={division.id} />
                <div className="form-grid two">
                  <div>
                    <label htmlFor="litterDam">Dam</label>
                    <select id="litterDam" name="damId" defaultValue="">
                      <option value="">Not recorded</option>
                      {rabbits.filter((rabbit) => rabbit.sex !== "MALE").map((rabbit) => (
                        <option key={rabbit.id} value={rabbit.id}>
                          {rabbit.tag}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="bornAt">Born on</label>
                    <input id="bornAt" name="bornAt" type="date" defaultValue={today()} required />
                  </div>
                  <div>
                    <label htmlFor="totalBorn">Total born</label>
                    <input id="totalBorn" name="totalBorn" type="number" min={1} required inputMode="numeric" />
                  </div>
                  <div>
                    <label htmlFor="bornAlive">Born alive</label>
                    <input id="bornAlive" name="bornAlive" type="number" min={0} required inputMode="numeric" />
                  </div>
                  <div>
                    <label htmlFor="stillborn">Stillborn</label>
                    <input id="stillborn" name="stillborn" type="number" min={0} inputMode="numeric" />
                  </div>
                  <div>
                    <label htmlFor="weaned">Weaned</label>
                    <input id="weaned" name="weaned" type="number" min={0} inputMode="numeric" />
                  </div>
                </div>
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save litter
                </button>
              </form>
            </Detail>

            <Detail id="rabbitry-health" summary="Record a health event">
              <form action={addHealthAction}>
                <input type="hidden" name="returnTo" value="/operations/rabbitry" />
                <label htmlFor="healthAnimal">Rabbit</label>
                <select id="healthAnimal" name="animalId" required>
                  {rabbits.map((rabbit) => (
                    <option key={rabbit.id} value={rabbit.id}>
                      {rabbit.tag} {rabbit.name ? `— ${rabbit.name}` : ""}
                    </option>
                  ))}
                </select>
                <div className="form-grid two">
                  <div>
                    <label htmlFor="healthType">Type</label>
                    <select id="healthType" name="type" defaultValue="CHECKUP">
                      <option value="CHECKUP">Check-up</option>
                      <option value="TREATMENT">Treatment</option>
                      <option value="VACCINATION">Vaccination</option>
                      <option value="ILLNESS">Illness</option>
                      <option value="INJURY">Injury</option>
                      <option value="DEWORMING">Deworming</option>
                      <option value="OTHER">Other</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="healthDate">Date</label>
                    <input id="healthDate" name="occurredAt" type="date" defaultValue={today()} />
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

      <Section title="Breeding and litters">
        <div className="card">
          {breedings.length === 0 ? (
            <EmptyState title="No breeding event recorded">Mating, pregnancy and litter records will appear here.</EmptyState>
          ) : (
            <ul className="list">
              {breedings.map((event) => (
                <li key={event.id}>
                  <div>
                    <span className="title">{label(event.status)}</span>
                    <div className="muted">
                      {shortDate(event.occurredAt)} · {event.litters.length} litter(s)
                    </div>
                  </div>
                  <Badge tone="info">{label(event.species)}</Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Section>
    </AppShell>
  );
}
