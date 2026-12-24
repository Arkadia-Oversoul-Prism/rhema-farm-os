import Link from "next/link";
import { signOut } from "@/auth";
import type { Actor } from "@/lib/permissions";
import { hasCapability, ROLE_LABELS } from "@/lib/permissions";

const NAV = [
  { href: "/", label: "Home", icon: "⌂" },
  { href: "/operations", label: "Operations", icon: "☀" },
  { href: "/sales", label: "Sales", icon: "₦" },
  { href: "/finance", label: "Finance", icon: "▤" },
  { href: "/records", label: "Records", icon: "☰" },
  { href: "/archive", label: "Archive", icon: "▦" }
];

export function AppShell({
  actor,
  title,
  subtitle,
  children
}: {
  actor: Actor;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <header className="topbar">
        <div className="brand">
          Rhema Farm OS
          <small>{ROLE_LABELS[actor.role]}</small>
        </div>
        <nav className="nav" aria-label="Primary">
          {NAV.map((item) => (
            <Link key={item.href} href={item.href}>
              {item.label}
            </Link>
          ))}
          {hasCapability(actor, "user:manage") ? <Link href="/admin">Settings</Link> : null}
        </nav>
        <div className="who">
          {actor.name}
          <form
            action={async () => {
              "use server";
              await signOut({ redirectTo: "/login" });
            }}
          >
            <button className="btn small secondary" type="submit" style={{ marginTop: 4 }}>
              Sign out
            </button>
          </form>
        </div>
      </header>

      <main>
        <h1>{title}</h1>
        {subtitle ? <p className="sub">{subtitle}</p> : null}
        {children}
      </main>

      <nav className="bottomnav" aria-label="Primary">
        {NAV.map((item) => (
          <Link key={item.href} href={item.href}>
            <span aria-hidden="true">{item.icon}</span>
            {item.label}
          </Link>
        ))}
      </nav>
    </>
  );
}
