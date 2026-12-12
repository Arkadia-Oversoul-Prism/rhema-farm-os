import { AppShell } from "@/components/AppShell";
import { Notice } from "@/components/Notice";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { listDivisions } from "@/lib/services/organisation";
import { listAnimalGroups, listAnimals, listBreedingEvents } from "@/lib/services/animals";
import { addAnimalAction, addBreedingAction, addGroupAction, addHealthAction, addLitterAction } from "@/app/actions";
import { label, money, shortDate, today } from "@/lib/format";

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
    listAnimals(actor, { species: "RABBIT", limit: 100 }),
    listAnimalGroups(actor, division?.id),
    listBreedingEvents(actor, division?.id)
  ]);

  const available = rabbits.filter((rabbit) => rabbit.status === "AVAILABLE" && rabbit.forSale);

  return (
    <AppShell actor={actor} title="Rabbitry" subtitle="Individual breeders, litters and group stock.">
      <Notice ok={ok} error={error} />

      <div className="grid three">
        <div className="stat">
          <b>{rabbits.length}</b>
          <span>Rabbits on record</span>
        </div>
        <div className="stat">
          <b>{available.length}</b>
          <span>Available for sale</span>
        </div>
        <div className="stat">
          <b>{groups.reduce((total, group) => total + group.count, 0)}</b>
          <span>Group stock</span>
        </div>
      </div>

      {canWrite && division ? (
        <div className="card">
          <details open>
            <summary>Register a rabbit</summary>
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
              <div className="row" style={{ marginTop: 10 }}>
                <label style={{ margin: 0 }}>
                  <input type="checkbox" name="forSale" style={{ width: "auto", marginRight: 6 }} /> Available for sale
                </label>
                <label style={{ margin: 0 }}>
                  <input type="checkbox" name="isBreedingStock" style={{ width: "auto", marginRight: 6 }} /> Breeding stock
                </label>
              </div>
              <button className="btn" type="submit" style={{ marginTop: 12 }}>
                Save rabbit
              </button>
            </form>
          </details>
        </div>
      ) : null}

      <h2>Rabbits</h2>
      <div className="card scroll">
        {rabbits.length === 0 ? (
          <p className="empty">No rabbits recorded yet.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Tag</th>
                <th>Breed</th>
                <th>Sex</th>
                <th>Status</th>
                <th>Owner</th>
                <th>Price</th>
              </tr>
            </thead>
            <tbody>
              {rabbits.map((rabbit) => (
                <tr key={rabbit.id}>
                  <td>
                    <strong>{rabbit.tag}</strong>
                    {rabbit.name ? <div className="muted">{rabbit.name}</div> : null}
                  </td>
                  <td>{rabbit.breed?.name ?? "—"}</td>
                  <td>{label(rabbit.sex)}</td>
                  <td>
                    <span className={rabbit.status === "AVAILABLE" ? "badge ok" : "badge"}>{label(rabbit.status)}</span>
                  </td>
                  <td>
                    {label(rabbit.ownerType)}
                    {rabbit.ownerName ? <div className="muted">{rabbit.ownerName}</div> : null}
                  </td>
                  <td>{rabbit.price ? money(rabbit.price.toString()) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <h2>Group stock</h2>
      <div className="card">
        {groups.length === 0 ? <p className="empty">No group stock recorded.</p> : null}
        {groups.map((group) => (
          <div className="spread" key={group.id} style={{ padding: "6px 0" }}>
            <div>
              <strong>{group.label}</strong>
              <div className="muted">
                {group.count} animals · {group.division.name}
              </div>
            </div>
            <span className={group.availableForSale ? "badge ok" : "badge"}>
              {group.availableForSale ? "for sale" : "not for sale"}
            </span>
          </div>
        ))}
        {canWrite && division ? (
          <details>
            <summary>Add group stock</summary>
            <form action={addGroupAction}>
              <input type="hidden" name="returnTo" value="/operations/rabbitry" />
              <input type="hidden" name="species" value="RABBIT" />
              <input type="hidden" name="divisionId" value={division.id} />
              <label htmlFor="label">Group label</label>
              <input id="label" name="label" required maxLength={80} />
              <div className="form-grid two">
                <div>
                  <label htmlFor="count">Number of animals</label>
                  <input id="count" name="count" type="number" min={0} required />
                </div>
                <div>
                  <label htmlFor="avgWeightKg">Average weight (kg)</label>
                  <input id="avgWeightKg" name="avgWeightKg" type="number" min={0} step="0.01" />
                </div>
              </div>
              <label htmlFor="pricePerUnit">Price per animal (₦)</label>
              <input id="pricePerUnit" name="pricePerUnit" type="number" min={0} step="0.01" />
              <label style={{ marginTop: 10 }}>
                <input type="checkbox" name="availableForSale" style={{ width: "auto", marginRight: 6 }} /> Available for sale
              </label>
              <button className="btn" type="submit" style={{ marginTop: 12 }}>
                Save group
              </button>
            </form>
          </details>
        ) : null}
      </div>

      <h2>Breeding and litters</h2>
      <div className="card">
        {breedings.length === 0 ? <p className="empty">No breeding events recorded.</p> : null}
        <ul className="list">
          {breedings.map((event) => (
            <li key={event.id}>
              <div>
                <strong>{label(event.status)}</strong>
                <div className="muted">
                  {shortDate(event.occurredAt)} · {event.litters.length} litter(s)
                </div>
              </div>
              <span className="badge">{event.species}</span>
            </li>
          ))}
        </ul>

        {canWrite && division ? (
          <>
            <details>
              <summary>Record a breeding event</summary>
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
            </details>

            <details>
              <summary>Record a litter</summary>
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
                    <input id="totalBorn" name="totalBorn" type="number" min={1} required />
                  </div>
                  <div>
                    <label htmlFor="bornAlive">Born alive</label>
                    <input id="bornAlive" name="bornAlive" type="number" min={0} required />
                  </div>
                  <div>
                    <label htmlFor="stillborn">Stillborn</label>
                    <input id="stillborn" name="stillborn" type="number" min={0} />
                  </div>
                  <div>
                    <label htmlFor="weaned">Weaned</label>
                    <input id="weaned" name="weaned" type="number" min={0} />
                  </div>
                </div>
                <button className="btn" type="submit" style={{ marginTop: 12 }}>
                  Save litter
                </button>
              </form>
            </details>

            <details>
              <summary>Record a health event</summary>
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
            </details>
          </>
        ) : null}
      </div>
    </AppShell>
  );
}
