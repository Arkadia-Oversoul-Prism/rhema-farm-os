import { AppShell } from "@/components/AppShell";
import { Notice } from "@/components/Notice";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import { listAnimalGroups, listAnimals, listBreedingEvents } from "@/lib/services/animals";
import { addAnimalAction, addBreedingAction, addHealthAction, addLitterAction } from "@/app/actions";
import { label, money, shortDate, today } from "@/lib/format";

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
    <AppShell actor={actor} title="Canine" subtitle="Individual dogs, health records, parentage and litters.">
      <Notice ok={ok} error={error} />

      <div className="grid three">
        <div className="stat">
          <b>{dogs.length}</b>
          <span>Dogs on record</span>
        </div>
        <div className="stat">
          <b>{dogs.filter((dog) => dog.forSale).length}</b>
          <span>Available</span>
        </div>
        <div className="stat">
          <b>{dogs.filter((dog) => dog.isBreedingStock).length}</b>
          <span>Breeding stock</span>
        </div>
      </div>

      <h2>Dogs</h2>
      <div className="card scroll">
        {dogs.length === 0 ? (
          <p className="empty">No dogs recorded yet.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Breed</th>
                <th>Sex</th>
                <th>Owner</th>
                <th>Custodian</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {dogs.map((dog) => (
                <tr key={dog.id}>
                  <td>
                    <strong>{dog.name ?? dog.tag}</strong>
                    <div className="muted">{dog.tag}</div>
                  </td>
                  <td>{dog.breed?.name ?? "—"}</td>
                  <td>{label(dog.sex)}</td>
                  <td>
                    {label(dog.ownerType)}
                    {dog.ownerName ? <div className="muted">{dog.ownerName}</div> : null}
                  </td>
                  <td>{dog.custodianName ?? "—"}</td>
                  <td>
                    <span className={dog.status === "AVAILABLE" ? "badge ok" : "badge"}>{label(dog.status)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {canWrite && division ? (
        <div className="card">
          <details>
            <summary>Register a dog</summary>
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
                  <input id="dogPrice" name="price" type="number" min={0} step="0.01" />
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
              <div className="row" style={{ marginTop: 10 }}>
                <label style={{ margin: 0 }}>
                  <input type="checkbox" name="forSale" style={{ width: "auto", marginRight: 6 }} /> Available for sale
                </label>
                <label style={{ margin: 0 }}>
                  <input type="checkbox" name="isBreedingStock" style={{ width: "auto", marginRight: 6 }} /> Breeding stock
                </label>
              </div>
              <button className="btn" type="submit" style={{ marginTop: 12 }}>
                Save dog
              </button>
            </form>
          </details>

          <details>
            <summary>Record a health event</summary>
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
          </details>

          <details>
            <summary>Record a litter</summary>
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
                  <input id="dogTotalBorn" name="totalBorn" type="number" min={1} required />
                </div>
                <div>
                  <label htmlFor="dogBornAlive">Born alive</label>
                  <input id="dogBornAlive" name="bornAlive" type="number" min={0} required />
                </div>
              </div>
              <button className="btn" type="submit" style={{ marginTop: 12 }}>
                Save litter
              </button>
            </form>
          </details>
        </div>
      ) : null}

      <h2>Breeding history</h2>
      <div className="card">
        {breedings.length === 0 ? <p className="empty">No breeding events recorded.</p> : null}
        <ul className="list">
          {breedings.map((event) => (
            <li key={event.id}>
              <div>
                <strong>{label(event.status)}</strong>
                <div className="muted">{shortDate(event.occurredAt)}</div>
              </div>
              <span className="badge">{event.litters.length} litter(s)</span>
            </li>
          ))}
        </ul>
      </div>

      <p className="muted">
        To reserve or sell a dog, create an order in Sales and choose the animal. Prices recorded here are a guide only.
      </p>
    </AppShell>
  );
}
