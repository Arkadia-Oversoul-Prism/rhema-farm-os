export const AI_SCOPE_READ = "ai:data:read";
export const AI_SCOPE_WRITE = "ai:data:write";
export const AI_SCOPES = [AI_SCOPE_READ, AI_SCOPE_WRITE] as const;

export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
export const AUTHORIZATION_CODE_TTL_SECONDS = 5 * 60;
export const PENDING_OPERATION_TTL_SECONDS = 30 * 60;
export const CONFIRMATION_TTL_SECONDS = 10 * 60;

export function publicBaseUrl(): string {
  const configured = process.env.AI_PUBLIC_BASE_URL || process.env.AUTH_URL || "http://localhost:3000";
  return configured.replace(/\/+$/, "");
}

export function issuer(): string {
  return publicBaseUrl();
}

export function mcpResourceUrl(): string {
  return `${publicBaseUrl()}/api/mcp`;
}

export function protectedResourceMetadataUrl(): string {
  return `${publicBaseUrl()}/.well-known/oauth-protected-resource`;
}

export function tokenSecret(): string {
  const secret = process.env.AI_TOKEN_SECRET || process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("AI_TOKEN_SECRET or AUTH_SECRET must be at least 32 characters.");
  }
  return secret;
}

export function maxImportBytes(): number {
  const configured = Number(process.env.AI_IMPORT_MAX_BYTES);
  return Number.isFinite(configured) && configured > 0 ? configured : 10 * 1024 * 1024;
}

export function maxImportRows(): number {
  const configured = Number(process.env.AI_IMPORT_MAX_ROWS);
  return Number.isFinite(configured) && configured > 0 ? configured : 5000;
}

export function maxImportColumns(): number {
  const configured = Number(process.env.AI_IMPORT_MAX_COLUMNS);
  return Number.isFinite(configured) && configured > 0 ? configured : 200;
}

export function maxWorkbookUncompressedBytes(): number {
  const configured = Number(process.env.AI_IMPORT_MAX_UNCOMPRESSED_BYTES);
  return Number.isFinite(configured) && configured > 0 ? configured : 100 * 1024 * 1024;
}

export function maxWorkbookZipEntries(): number {
  const configured = Number(process.env.AI_IMPORT_MAX_ZIP_ENTRIES);
  return Number.isFinite(configured) && configured > 0 ? configured : 2000;
}

export function maxWorkbookEntryUncompressedBytes(): number {
  const configured = Number(process.env.AI_IMPORT_MAX_ENTRY_UNCOMPRESSED_BYTES);
  return Number.isFinite(configured) && configured > 0 ? configured : 50 * 1024 * 1024;
}

/** The OAuth client id is server-issued; the display name is not authoritative. */
export function sourceLabel(clientId: string | null | undefined): string {
  return `ai:client:${(clientId || "unknown").trim().replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 80)}`;
}

export function trustedClientIds(): string[] {
  return (process.env.AI_TRUSTED_CLIENT_IDS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export function isTrustedClient(clientId: string): boolean {
  return trustedClientIds().includes(clientId);
}
