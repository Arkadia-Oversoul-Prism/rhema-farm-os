import Link from "next/link";
import { Badge, EmptyState } from "@/components/ui";
import { label, money, shortDate } from "@/lib/format";
import { statusTone } from "@/lib/status";

type AnimalRow = {
  id: string;
  tag: string;
  name: string | null;
  sex: string;
  status: string;
  forSale: boolean;
  isBreedingStock: boolean;
  price: unknown;
  dateOfBirth: Date | string | null;
  ownerType: string;
  ownerName: string | null;
  custodianName: string | null;
  breed: { name: string } | null;
  division: { name: string };
};

export function AnimalDirectory({
  animals,
  emptyTitle
}: {
  animals: AnimalRow[];
  emptyTitle: string;
}) {
  if (animals.length === 0) {
    return <EmptyState title={emptyTitle}>Register the first animal to begin the record.</EmptyState>;
  }

  return (
    <ul className="record-list">
      {animals.map((animal) => (
        <li key={animal.id}>
          <Link className="record" href={`/operations/animals/${animal.id}`}>
            <div className="record-top">
              <div>
                <div className="record-title">
                  {animal.name ?? animal.tag}
                  {animal.name ? <span className="muted-sm"> · {animal.tag}</span> : null}
                </div>
                <div className="record-sub">
                  {animal.breed?.name ?? "Breed not recorded"} · {label(animal.sex)}
                  {animal.dateOfBirth ? ` · born ${shortDate(animal.dateOfBirth)}` : ""}
                </div>
              </div>
              <div className="row" style={{ justifyContent: "flex-end" }}>
                <Badge tone={statusTone(animal.status)}>{label(animal.status)}</Badge>
                {animal.forSale ? <Badge tone="brass">for sale</Badge> : null}
                {animal.isBreedingStock ? <Badge tone="info">breeding</Badge> : null}
              </div>
            </div>
            <div className="record-meta">
              <span>
                {label(animal.ownerType)}
                {animal.ownerName ? ` · ${animal.ownerName}` : ""}
              </span>
              <span>Custodian {animal.custodianName ?? "—"}</span>
              <span>{animal.price ? money(String(animal.price)) : "Price not recorded"}</span>
              <span>{animal.division.name}</span>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}
