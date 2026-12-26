import Link from "next/link";
import type { ReactNode } from "react";

export type Tone = "neutral" | "ok" | "warn" | "danger" | "info" | "brass" | "outline";

const TONE_CLASS: Record<Tone, string> = {
  neutral: "badge",
  ok: "badge ok",
  warn: "badge warn",
  danger: "badge red",
  info: "badge info",
  brass: "badge brass",
  outline: "badge outline"
};

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={TONE_CLASS[tone]}>{children}</span>;
}

export function Dot({ tone = "neutral" }: { tone?: Tone }) {
  return <span className={`dot ${tone === "neutral" ? "" : tone}`} aria-hidden="true" />;
}

export function Stat({
  label,
  value,
  hint,
  tone = "neutral",
  href
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: Tone;
  href?: string;
}) {
  const className = `stat ${tone === "neutral" ? "" : tone}${href ? " link" : ""}`;
  const body = (
    <>
      <b>{value}</b>
      <span>{label}</span>
      {hint ? <div className="meta">{hint}</div> : null}
    </>
  );
  if (href) {
    return (
      <Link className={className} href={href}>
        {body}
      </Link>
    );
  }
  return <div className={className}>{body}</div>;
}

export function Section({
  title,
  action,
  hint,
  id,
  children
}: {
  title: string;
  action?: ReactNode;
  hint?: ReactNode;
  id?: string;
  children: ReactNode;
}) {
  return (
    <section id={id}>
      <div className="section-head">
        <div>
          <h2>{title}</h2>
          {hint ? <p className="muted" style={{ margin: "4px 0 0" }}>{hint}</p> : null}
        </div>
        {action ? <div className="link">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <div className="es-title">{title}</div>
      {children ? <p>{children}</p> : null}
    </div>
  );
}

export function Crumbs({ items }: { items: Array<{ href?: string; label: string }> }) {
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      {items.map((item, index) => (
        <span key={`${item.label}-${index}`}>
          {item.href ? <Link href={item.href}>{item.label}</Link> : <span aria-current="page">{item.label}</span>}
          {index < items.length - 1 ? <span aria-hidden="true"> / </span> : null}
        </span>
      ))}
    </nav>
  );
}

export function KeyValue({ items }: { items: Array<{ label: string; value: ReactNode }> }) {
  return (
    <dl className="kv-grid">
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
