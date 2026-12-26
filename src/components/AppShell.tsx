import Link from "next/link";
import type { ReactNode } from "react";
import { signOut } from "@/auth";
import type { Actor } from "@/lib/permissions";
import { hasCapability, ROLE_LABELS } from "@/lib/permissions";
import { NavLinks, type NavItem } from "./NavLinks";

const CORE_NAV: NavItem[] = [
  { href: "/", label: "Home", icon: "⌂" },
  { href: "/operations", label: "Operations", icon: "☀" },
  { href: "/sales", label: "Sales", icon: "₦" },
  { href: "/records", label: "Records", icon: "☰" },
  { href: "/archive", label: "Archive", icon: "▦" }
];

const FINANCE_ITEM: NavItem = { href: "/finance", label: "Finance", icon: "▤" };

function desktopNav(actor: Actor): NavItem[] {
  const items = [...CORE_NAV];
  if (hasCapability(actor, "finance:read")) {
    items.splice(3, 0, FINANCE_ITEM);
  }
  if (hasCapability(actor, "user:manage")) {
    items.push({ href: "/admin", label: "Access & settings", icon: "⚙" });
  }
  return items;
}

/** Five slots at most: the phone navigation must stay thumb-sized. */
function mobileNav(actor: Actor): NavItem[] {
  if (hasCapability(actor, "finance:read")) {
    return [
      CORE_NAV[0],
      CORE_NAV[1],
      CORE_NAV[2],
      FINANCE_ITEM,
      { href: "/records", label: "Records", icon: "☰" }
    ];
  }
  return CORE_NAV;
}

export function AppShell({
  actor,
  title,
  subtitle,
  eyebrow,
  crumbs,
  actions,
  children
}: {
  actor: Actor;
  title: string;
  subtitle?: string;
  eyebrow?: string;
  crumbs?: Array<{ href?: string; label: string }>;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const desktop = desktopNav(actor);
  const mobile = mobileNav(actor);
  const firstName = actor.name.split(" ")[0];

  const signOutForm = (
    <form
      action={async () => {
        "use server";
        await signOut({ redirectTo: "/login" });
      }}
    >
      <button className="signout" type="submit">
        Sign out
      </button>
    </form>
  );

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <Link href="/" className="brand" aria-label="Rhema Farm OS home">
            <span className="brand-mark" aria-hidden="true">R</span>
            <span className="brand-text">
              Rhema Farm OS
              <small>Operations</small>
            </span>
          </Link>
        </div>
        <div className="role-tag">
          <b>{ROLE_LABELS[actor.role]}</b>
          {actor.name}
        </div>
        <NavLinks items={desktop} withIcons />
        <div className="sidebar-foot">
          <div className="name">{actor.name}</div>
          <div>{ROLE_LABELS[actor.role]}</div>
          {signOutForm}
        </div>
      </aside>

      <div className="app-main">
        <header className="topbar">
          <Link href="/" className="brand" aria-label="Rhema Farm OS home">
            <span className="brand-mark" aria-hidden="true">R</span>
            <span className="brand-text">
              Rhema Farm OS
              <small>{ROLE_LABELS[actor.role]}</small>
            </span>
          </Link>
          <div className="who">
            <span>{firstName}</span>
            <form
              action={async () => {
                "use server";
                await signOut({ redirectTo: "/login" });
              }}
            >
              <button className="btn small secondary" type="submit">
                Sign out
              </button>
            </form>
          </div>
        </header>

        <main>
          {crumbs ? (
            <nav className="crumbs" aria-label="Breadcrumb">
              {crumbs.map((crumb, index) => (
                <span key={`${crumb.label}-${index}`}>
                  {crumb.href ? <Link href={crumb.href}>{crumb.label}</Link> : <span aria-current="page">{crumb.label}</span>}
                  {index < crumbs.length - 1 ? <span aria-hidden="true"> / </span> : null}
                </span>
              ))}
            </nav>
          ) : null}
          <div className="page-head">
            <div className="titles">
              {eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
              <h1>{title}</h1>
              {subtitle ? <p className="sub">{subtitle}</p> : null}
            </div>
            {actions ? <div className="actions">{actions}</div> : null}
          </div>
          {children}
        </main>
      </div>

      <NavLinks items={mobile} className="tabbar" withIcons />
    </div>
  );
}
