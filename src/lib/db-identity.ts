export type ConnectionTarget = {
  provider: "neon" | "postgres";
  host: string;
  endpoint: string | null;
  pooler: boolean;
  region: string | null;
  databaseFromUrl: string | null;
};

/**
 * Describes the configured database target without exposing credentials.
 * Only host-level metadata and the database name are returned.
 */
export function describeConnectionTarget(raw: string | undefined | null): ConnectionTarget | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return null;
  const host = url.hostname;
  if (!host) return null;
  const labels = host.split(".");
  const region = labels.find((part) => /^[a-z]{2}-[a-z]+-\d+$/.test(part)) ?? null;
  const rawDatabase = url.pathname.replace(/^\/+/, "");
  let databaseFromUrl: string | null = rawDatabase || null;
  try {
    databaseFromUrl = decodeURIComponent(rawDatabase) || null;
  } catch {
    // Keep the undecoded name rather than failing the diagnostic.
  }
  return {
    provider: host.endsWith(".neon.tech") ? "neon" : "postgres",
    host,
    endpoint: labels[0] || null,
    pooler: labels[0]?.endsWith("-pooler") ?? false,
    region,
    databaseFromUrl
  };
}
