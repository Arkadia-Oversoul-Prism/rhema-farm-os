const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export type DatabaseTargetOptions = {
  env?: NodeJS.ProcessEnv;
  operation?: string;
};

/**
 * Refuses non-local or production targets unless the operator explicitly
 * acknowledges the target. Errors deliberately never echo the URL.
 */
export function assertSafeDatabaseTarget(
  rawUrl: string | undefined,
  options: DatabaseTargetOptions = {}
): URL {
  const operation = options.operation ?? "database operation";
  if (!rawUrl || rawUrl.trim() === "") {
    throw new Error(`DATABASE_URL is required for ${operation}.`);
  }

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(`DATABASE_URL is malformed for ${operation}.`);
  }
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    throw new Error(`DATABASE_URL must use the postgresql protocol for ${operation}.`);
  }

  const unixSocketHost = url.searchParams.get("host");
  const local =
    LOOPBACK_HOSTS.has(url.hostname.toLowerCase()) ||
    (url.hostname === "" && Boolean(unixSocketHost?.startsWith("/")));
  const env = options.env ?? process.env;
  const override = env.ALLOW_NON_LOCAL_RECONCILE === "1";

  if (env.NODE_ENV === "production" && !override) {
    throw new Error(
      `Refusing ${operation} in NODE_ENV=production. Set ALLOW_NON_LOCAL_RECONCILE=1 only after reviewing the target.`
    );
  }
  if (!local && !override) {
    throw new Error(
      `Refusing ${operation} against a non-local database host. Set ALLOW_NON_LOCAL_RECONCILE=1 only after reviewing the target.`
    );
  }

  return url;
}
