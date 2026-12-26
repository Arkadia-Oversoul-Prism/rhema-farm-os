import Link from "next/link";
import { AppShell } from "@/components/AppShell";
import { requirePageActor } from "@/lib/session";
import { hasCapability } from "@/lib/permissions";
import { Section } from "@/components/ui";
import { label, shortDate } from "@/lib/format";
import {
  getArchivePackage,
  listArchivePackages,
  listArchiveRecords,
  reconstructionSource
} from "@/lib/services/historical-import";

export const dynamic = "force-dynamic";

type ArchiveSearch = {
  packageId?: string;
  dataset?: string;
  classification?: string;
  sourceClass?: string;
  hatch?: string;
  q?: string;
  offset?: string;
};

const PAGE_SIZE = 50;

const GOVERNANCE_CLASSIFICATIONS: Array<{ value: string; label: string; note: string }> = [
  { value: "IMPORTABLE_AFTER_CONFIRMATION", label: "Importable after confirmation", note: "Still requires record-specific human confirmation" },
  { value: "REQUIRES_MISSING_INFORMATION", label: "Requires missing information", note: "Pond, count, date or other facts are not known" },
  { value: "UNSUPPORTED_BY_CURRENT_SCHEMA", label: "Unsupported by current schema", note: "No operational model can hold this yet" },
  { value: "CONFLICT_REQUIRES_HUMAN_REVIEW", label: "Conflict, human review", note: "Sources disagree; preserved as recorded" },
  { value: "REFERENCE_ONLY", label: "Reference only", note: "Useful evidence, not an operational fact" },
  { value: "NOT_AN_OPERATIONAL_FACT", label: "Not an operational fact", note: "Narrative, summary or non-operational material" }
];

function statusClass(status: string): string {
  if (status === "EXECUTED") return "badge ok";
  if (status === "APPROVED") return "badge warn";
  if (status === "REJECTED") return "badge red";
  return "badge";
}

function dateTime(value: Date | string | null | undefined): string {
  if (!value) return "—";
  const date = typeof value === "string" ? new Date(value) : value;
  return date.toISOString().slice(0, 16).replace("T", " ");
}

export default async function ArchivePage({
  searchParams
}: {
  searchParams: Promise<ArchiveSearch>;
}) {
  const actor = await requirePageActor("ops:read");
  const params = await searchParams;
  const packages = await listArchivePackages(actor);
  const requested = params.packageId;
  const fallback = packages.find((item) => item.status === "EXECUTED") ?? packages[0];
  const selectedId = requested && packages.some((item) => item.id === requested) ? requested : fallback?.id;
  const selected = selectedId ? await getArchivePackage(actor, selectedId) : null;
  const offset = Math.max(Number(params.offset ?? "0") || 0, 0);
  const result = selected
    ? await listArchiveRecords(actor, {
        batchId: selected.id,
        dataset: params.dataset,
        classification: params.classification,
        sourceClass: params.sourceClass,
        hatch: params.hatch,
        q: params.q,
        limit: PAGE_SIZE,
        offset
      })
    : { total: 0, limit: PAGE_SIZE, offset: 0, records: [] };

  const query = (overrides: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    const values: Record<string, string | undefined> = {
      packageId: selected?.id,
      dataset: params.dataset,
      classification: params.classification,
      sourceClass: params.sourceClass,
      hatch: params.hatch,
      q: params.q,
      ...overrides
    };
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
    }
    const text = next.toString();
    return text ? `/archive?${text}` : "/archive";
  };

  const start = result.total === 0 ? 0 : offset + 1;
  const end = Math.min(offset + PAGE_SIZE, result.total);

  return (
    <AppShell
      actor={actor}
      eyebrow="Archive"
      crumbs={[{ label: "Archive" }]}
      title="Historical archive"
      subtitle="Reconstructed Phase 2 records, preserved with their source and uncertainty."
    >
      <div className="alert ok">
        <strong>Reconstructed archive — not operational.</strong> These records are evidence and
        reconciliation material. They are not verified stock, mortality, feeding, treatment,
        financial or incident records, and they never change operational totals.
      </div>

      {selected ? (
        <Section title="Governance summary" hint="Why these records are not operational stock.">
          <div className="grid three">
            {GOVERNANCE_CLASSIFICATIONS.map((item) => {
              const count = selected.classifications.find((row) => row.classification === item.value)?.count ?? 0;
              return (
                <div className="card" key={item.value} style={{ margin: 0 }}>
                  <div className="muted-sm">{item.label}</div>
                  <div style={{ fontFamily: "var(--font-display)", fontSize: 26, color: "var(--forest-900)" }}>{count}</div>
                  <div className="muted">{item.note}</div>
                </div>
              );
            })}
          </div>
          <div className="notice-band">
            <span className="ico" aria-hidden="true">◈</span>
            <div>
              <strong>Zero records are eligible for immediate operational import.</strong> The only permitted path is
              Preview → ADMIN approval → ADMIN execution, and execution writes archive rows only. It never creates or
              alters fish cohorts, mortality, observations, feeding events, treatments or incidents.
            </div>
          </div>
        </Section>
      ) : null}

      <h2>Packages</h2>
      {packages.length === 0 ? (
        <div className="card">
          <p className="empty">No historical archive package has been imported yet.</p>
          {hasCapability(actor, "user:manage") ? (
            <Link className="btn" href="/admin/historical-import">
              Import the reconstruction package
            </Link>
          ) : null}
        </div>
      ) : (
        <div className="stack">
          {packages.map((item) => (
            <div className="card" key={item.id} style={{ margin: 0 }}>
              <div className="spread">
                <div>
                  <strong>{item.sourcePackage}</strong>
                  <div className="muted">
                    {item._count.records} archived records · {item.recordCount} source records ·{" "}
                    {shortDate(item.createdAt)}
                  </div>
                  <div className="muted" style={{ wordBreak: "break-all" }}>
                    SHA-256 {item.sourceChecksum}
                  </div>
                </div>
                <span className={statusClass(item.status)}>{label(item.status)}</span>
              </div>
              <div className="row" style={{ marginTop: 10 }}>
                <Link className="btn small secondary" href={`/archive?packageId=${item.id}`}>
                  Open package
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}

      {selected ? (
        <>
          <h2>Package contents</h2>
          <div className="card">
            <div className="spread">
              <div>
                <strong>{selected.sourcePackage}</strong>
                <div className="muted">
                  {selected._count.records} archived records · {selected.recordCount} source records
                </div>
                <div className="muted">
                  Imported {dateTime(selected.executedAt)} by{" "}
                  {selected.executedById ? selected.actorNames[selected.executedById] ?? selected.executedById : "—"}
                </div>
              </div>
              <span className={statusClass(selected.status)}>{label(selected.status)}</span>
            </div>
            <div className="muted" style={{ marginTop: 8, wordBreak: "break-all" }}>
              Package SHA-256: {selected.sourceChecksum}
            </div>
            <div className="muted">
              {Array.isArray(selected.sourceFiles) ? selected.sourceFiles.length : 0} source files ·{" "}
              {selected.datasets.length} datasets with archived rows
            </div>
            {hasCapability(actor, "user:manage") ? (
              <div className="row" style={{ marginTop: 10 }}>
                <Link className="btn small secondary" href="/admin/historical-import">
                  Manage import
                </Link>
              </div>
            ) : null}
          </div>

          <h2>Datasets</h2>
          <div className="row">
            <Link
              className={!params.dataset ? "btn small" : "btn small secondary"}
              href={query({ dataset: undefined, offset: undefined })}
            >
              All records ({selected._count.records})
            </Link>
            {selected.datasets.map((item) => (
              <Link
                key={item.dataset}
                className={params.dataset === item.dataset ? "btn small" : "btn small secondary"}
                href={query({ dataset: item.dataset, offset: undefined })}
              >
                {label(item.dataset)} ({item.count})
              </Link>
            ))}
          </div>

          <h2>Filter</h2>
          <form className="card" method="get" action="/archive">
            <input type="hidden" name="packageId" value={selected.id} />
            <div className="form-grid two">
              <div>
                <label htmlFor="archive-dataset">Dataset</label>
                <select id="archive-dataset" name="dataset" defaultValue={params.dataset ?? ""}>
                  <option value="">All datasets</option>
                  {selected.datasets.map((item) => (
                    <option key={item.dataset} value={item.dataset}>
                      {label(item.dataset)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="archive-classification">Reconciliation status</label>
                <select
                  id="archive-classification"
                  name="classification"
                  defaultValue={params.classification ?? ""}
                >
                  <option value="">All statuses</option>
                  {selected.classifications.map((item) => (
                    <option key={item.classification} value={item.classification}>
                      {label(item.classification)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="archive-evidence">Evidence type</label>
                <select id="archive-evidence" name="sourceClass" defaultValue={params.sourceClass ?? ""}>
                  <option value="">All evidence types</option>
                  {selected.sourceClasses.map((item) => (
                    <option key={item.sourceClass} value={item.sourceClass}>
                      {label(item.sourceClass)}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="archive-hatch">Hatch / batch reference</label>
                <input
                  id="archive-hatch"
                  name="hatch"
                  list="archive-hatches"
                  defaultValue={params.hatch ?? ""}
                  placeholder="e.g. 1.6"
                />
                <datalist id="archive-hatches">
                  {selected.hatches.map((hatch) => (
                    <option key={hatch} value={hatch} />
                  ))}
                </datalist>
              </div>
              <div>
                <label htmlFor="archive-q">Search</label>
                <input
                  id="archive-q"
                  name="q"
                  defaultValue={params.q ?? ""}
                  placeholder="Record ID, description, pond..."
                />
              </div>
            </div>
            <div className="row" style={{ marginTop: 12 }}>
              <button className="btn" type="submit">
                Apply filters
              </button>
              <Link className="btn secondary" href={`/archive?packageId=${selected.id}`}>
                Clear
              </Link>
            </div>
          </form>

          <h2>Archived records</h2>
          <p className="muted">
            Showing {start}–{end} of {result.total}. Each row is a reconstructed record, not an
            operational fact.
          </p>
          {result.records.length === 0 ? (
            <div className="card">
              <p className="empty">
                {selected._count.records === 0
                  ? "This package has been previewed but not executed, so it has no archive rows."
                  : "No records match these filters."}
              </p>
            </div>
          ) : (
            <ul className="list">
              {result.records.map((record) => {
                const source = reconstructionSource(record);
                return (
                  <li key={record.id}>
                    <div>
                      <Link href={`/archive/records/${record.id}`}>
                        <strong>{record.reconId}</strong>
                      </Link>{" "}
                      <span className="badge">{label(record.dataset)}</span>{" "}
                      <span className="badge">{label(record.classification)}</span>
                      {source._redacted ? <span className="badge red">redacted</span> : null}
                      <div className="muted">
                        {record.sourceFile ?? "source file unknown"} · row{" "}
                        {record.sourceRow ?? "—"} · {record.recordType}
                      </div>
                      <div className="muted">
                        {source.description || "No description"} · confidence {record.confidence} ·{" "}
                        {label(record.sourceClass)}
                      </div>
                    </div>
                    <span className="badge">not operational</span>
                  </li>
                );
              })}
            </ul>
          )}

          {result.total > PAGE_SIZE ? (
            <div className="row" style={{ marginTop: 12 }}>
              {offset > 0 ? (
                <Link
                  className="btn small secondary"
                  href={query({ offset: String(Math.max(offset - PAGE_SIZE, 0)) })}
                >
                  Previous
                </Link>
              ) : null}
              {offset + PAGE_SIZE < result.total ? (
                <Link className="btn small secondary" href={query({ offset: String(offset + PAGE_SIZE) })}>
                  Next
                </Link>
              ) : null}
            </div>
          ) : null}
        </>
      ) : null}

      <div className="card">
        <strong>Promotion boundary</strong>
        <p className="muted" style={{ marginBottom: 0 }}>
          No archive record is promoted automatically. A future controlled promotion workflow must
          require record-specific human review, resolved missing information, operational validation
          and an audit link before any reconstructed value can become an operational record.
        </p>
      </div>
    </AppShell>
  );
}
