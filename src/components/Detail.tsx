"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** A disclosure that opens itself when linked to by hash (e.g. /page#action-water). */
export function Detail({
  id,
  summary,
  defaultOpen = false,
  children
}: {
  id?: string;
  summary: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (!id) return;
    const openFromHash = () => {
      if (!ref.current || window.location.hash !== `#${id}`) return;
      ref.current.open = true;
      ref.current.scrollIntoView({ block: "start" });
    };
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, [id]);

  return (
    <details id={id} ref={ref} open={defaultOpen}>
      <summary>{summary}</summary>
      {children}
    </details>
  );
}
