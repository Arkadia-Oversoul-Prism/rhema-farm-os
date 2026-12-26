"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export type NavItem = { href: string; label: string; icon: string };

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function NavLinks({
  items,
  className,
  withIcons = false
}: {
  items: NavItem[];
  className?: string;
  withIcons?: boolean;
}) {
  const pathname = usePathname();
  return (
    <nav className={className} aria-label={className === "tabbar" ? "Primary mobile" : "Primary"}>
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          aria-current={isActive(pathname, item.href) ? "page" : undefined}
        >
          {withIcons ? (
            <span className="ico" aria-hidden="true">
              {item.icon}
            </span>
          ) : null}
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
