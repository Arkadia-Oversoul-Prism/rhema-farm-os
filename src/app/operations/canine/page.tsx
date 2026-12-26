import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { AnimalDirectory } from "@/components/AnimalDirectory";
import { Detail } from "@/components/Detail";
import { Notice } from "@/components/Notice";
import { Badge, EmptyState, Section } from "@/components/ui";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import { listAnimals, listBreedingEvents } from "@/lib/services/animals";
import { addAnimalAction, addHealthAction, addLitterAction } from "@/app/actions";
import { label, shortDate, today } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function CaninePage({
  searchParams
}: {
  searchParams: Promise<{ ok?: string; error?: string }>;
}) {
  const actor = await requirePageActor("ops:read");
  const { ok, error } = await searchParams;
  const divisions = await listDivisions(actor);
  const division = divisions.find((item) => /dog|canine|kennel/i.test(item.name)) ?? divisions[0];
  const canWrite = hasCapability(actor, "ops:write");

  const [dogs, breedings] = await Promise.all([
    listAnimals(actor, { species: "DOG", limit: 200 }),
    listBreedingEvents(actor, division?.id)
  ]);

  return (
    <AppShell
      actor={actor}
      eyebrow="Operations · Canine"
      title="Canine"
      subtitle="Individual dogs, ownership and custodian, parentage, health and litters."
      crumbs={[{ href: "/operations", label: "Operations" }, { label: "Canine" }]}
      actions={
        canWrite ? (
          <Link className="btn small" href="#register-dog">
            Register a dog
          </Link>
        ) : undefined
      }
    >
      <Notice ok={ok} error={error} />

      <div className="kpi-strip">
        <div className="kpi">
          <span className="label">Dogs on record</span>
          <span className="value">{dogs.length}</span>
          <span className="hint">Individual animals</span>
        </div>
        <div className="kpi">
          <span className="label">Available</span>
          <span className="value">{dogs.filter((dog) => dog.forSale).length}</span>
          <span className="hint">Marked for sale</span>
        </div>
        <div className="kpi">
          <span className="label">Breeding stock</span>
          <span className="value">{dogs.filter((dog) => dog.isBreedingStock).length}</span>
          <span className="hint">Breeders kept as individuals</span>
        </div>
        <div className="kpi">
          <span className="label">Breeding events</span>
          <span className="value">{breedings.length}</span>
          <span className="hint">{breedings.reduce((total, event) => total + event.litters.length, 0)} litter(s)</span>
        </div>
      </div>

      <Section title="Dogs" hint="Open a dog for parentage, health and ownership history.">
        <div className="card">
          <AnimalDirectory animals={dogs} emptyTitle="No dog recorded yet" />
        </div>
      </Section>

      {canWrite && division ? (
        <Section title="Register and record">
          <div className="card">
            <Detail id="register-dog" summary="Register a dog" defaultOpen>
              <form action={addAnimalAction}>
                <input type="hidden" name="returnTo" value="/operations/canine" />
                <input type="hidden" name="species" value="DOG" />
                <input type="hidden" name="divisionId" value={division.id} />
                <div className="form-grid two">
                  <div>
                    <label htmlFor="dogTag">Tag</label>
                    <input id="dogTag" name="tag" required maxLength={40} />
                  </div>
                  <div>
                    <label htmlFor="dogName">Name</label>
                    <input id="dogName" name="name" maxLength={80} />
                  </div>
                  <div>
                    <label htmlFor="dogBreed">Breed</label>
                    <input id="dogBreed" name="breedName" maxLength={60} />
                  </div>
                  <div>
                    <label htmlFor="dogSex">Sex</label>
                    <select id="dogSex" name="sex" defaultValue="UNKNOWN">
                      <option value="FEMALE">Female</option>
                      <option value="MALE">Male</option>
                      <option value="UNKNOWN">Unknown</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="dogDob">Date of birth</label>
                    <input id="dogDob" name="dateOfBirth" type="date" />
                  </div>
                  <div>
                    <label htmlFor="dogPrice">Price (₦)</label>
                    <input id="dogPrice" name="price" type="number" min={0} step="0.01" inputMode="decimal" />
                  </div>
                  <div>
                    <label htmlFor="dogOwnerType">Ownership</label>
                    <select id="dogOwnerType" name="ownerType" defaultValue="UNKNOWN">
                      <option value="UNKNOWN">Not yet verified</option>
                      <option value="INDIVIDUAL">Individual</option>
                      <option value="FAMILY">Family</option>
                      <option value="CHURCH">Church</option>
                      <option value="COMPANY">Company</option>
                      <option value="SHARED">Shared</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="dogOwnerName">Reported owner</label>
                    <input id="dogOwnerName" name="ownerName" maxLength={120} />
                  </div>
                  <div>
                    <label htmlFor="dogCustodian">Custodian</label>
                    <input id="dogCustodian" name="custodianName" maxLength={120} />
                  </div>
                  <div>
                    <label htmlFor="dogSire">Sire (father)</label>
                    <select id="dogSire" name="sireId" defaultValue="">
                      <option value="">Not recorded</option>
                      {dogs.filter((dog) => dog.sex !== "FEMALE").map((dog) => (
                        <option key={dog.id} value={dog.id}>
                          {dog.name ?? dog.tag}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="dogDam">Dam (mother)</label>
                    <select id="dogDam" name="damId" defaultValue="">
                      <option value="">Not recorded</option>
                      {dogs.filter((dog) => dog.sex !== "MALE").map((dog) => (
                        <option key={dog.id} value={dog.id}>
                          {dog.name ?? dog.tag}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <label htmlFor="dogNotes">Notes</label>
                <textarea id="dogNotes" name="notes" />
                <div className="check-row">
                  <label>
                    <input type="checkbox" name="forSale" /> Available for sale
                  </label>
                  <label>
                    <input type="checkbox" name="isBreedingStock" /> Breeding stock
                  </label>
                </div>
                <button className="btn" type="submit">
                  Save dog
                </button>
              </form>
            </Detail>

            <Detail id="dog-health" summary="Record a health event">
              <form action={addHealthAction}>
                <input type="hidden" name="returnTo" value="/operations/canine" />
                <label htmlFor="dogHealthAnimal">Dog</label>
                <select id="dogHealthAnimal" name="animalId" required>
                  {dogs.map((dog) => (
                    <option key={dog.id} value={dog.id}>
                      {dog.name ?? dog.tag}
                    </option>
                  ))}
                </select>
                <div className="form-grid two">
                  <div>
                    <label htmlFor="dogHealthType">Type</label>
                    <select id="dogHealthType" name="type" defaultValue="VACCINATION">
                      <option value="VACCINATION">Vaccination</option>
                      <option value="TREATMENT">Treatment</option>
                      <option value="CHECKUP">Check-up</option>
                      <option value="ILLNESS">Illness</option>
                      <option value="INJURY">Injury</option>
                      <option value="DEWORMING">Deworming</option>
                      <option value="OTHER">Other</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="dogHealthDate">Date</label>
                    <input id="dogHealthDate" name="occurredAt" type="date" defaultValue={today()} />
                  </div>
                </div>
                <label htmlFor="dogHealthDescription">What was observed or done</label>
                <textarea id="dogHealthDescription" name="description" required />
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save health event
                </button>
              </form>
            </Detail>

            <Detail id="dog-litter" summary="Record a litter">
              <form action={addLitterAction}>
                <input type="hidden" name="returnTo" value="/operations/canine" />
                <input type="hidden" name="divisionId" value={division.id} />
                <div className="form-grid two">
                  <div>
                    <label htmlFor="dogLitterDam">Dam</label>
                    <select id="dogLitterDam" name="damId" defaultValue="">
                      <option value="">Not recorded</option>
                      {dogs.filter((dog) => dog.sex !== "MALE").map((dog) => (
                        <option key={dog.id} value={dog.id}>
                          {dog.name ?? dog.tag}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="dogLitterBornAt">Born on</label>
                    <input id="dogLitterBornAt" name="bornAt" type="date" defaultValue={today()} required />
                  </div>
                  <div>
                    <label htmlFor="dogTotalBorn">Total born</label>
                    <input id="dogTotalBorn" name="totalBorn" type="number" min={1} required inputMode="numeric" />
                  </div>
                  <div>
                    <label htmlFor="dogBornAlive">Born alive</label>
                    <input id="dogBornAlive" name="bornAlive" type="number" min={0} required inputMode="numeric" />
                  </div>
                </div>
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save litter
                </button>
              </form>
            </Detail>
          </div>
        </Section>
      ) : null}

      <Section title="Breeding history">
        <div className="card">
          {breedings.length === 0 ? (
            <EmptyState title="No breeding event recorded">Mating and litter records will appear here.</EmptyState>
          ) : (
            <ul className="list">
              {breedings.map((event) => (
                <li key={event.id}>
                  <div>
                    <span className="title">{label(event.status)}</span>
                    <div className="muted">{shortDate(event.occurredAt)}</div>
                  </div>
                  <div className="row">
                    <Badge tone="info">{event.litters.length} litter(s)</Badge>
                    <Badge tone="outline">{label(event.species)}</Badge>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Section>

      <p className="muted">
        To reserve or sell a dog, create an order in Sales and choose the animal. Prices recorded here are a guide only.
      </p>
    </AppShell>
  );
}
