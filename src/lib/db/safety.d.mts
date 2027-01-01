export type DatabaseEnv = Record<string, string | undefined>;

export type DatabaseTarget = {
  host: string;
  databaseName: string;
  isLocal: boolean;
  explicitlyAllowed: boolean;
};

export class UnsafeDatabaseError extends Error {
  constructor(message: string, target?: DatabaseTarget);
  readonly name: "UnsafeDatabaseError";
  readonly target?: DatabaseTarget;
}

export function inspectDatabaseUrl(
  raw: string | undefined,
  env?: DatabaseEnv,
): DatabaseTarget;

export function assertSafeDatabaseUrl(
  raw?: string,
  env?: DatabaseEnv,
): DatabaseTarget;

export function resetTestDatabase(
  rawUrl: string | undefined,
  options?: {
    cwd?: string;
    execFileSync?: (
      command: string,
      args: readonly string[],
      options: { cwd?: string; stdio?: string; env: Record<string, string | undefined> },
    ) => unknown;
  },
): DatabaseTarget;
