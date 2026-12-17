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

export function sourceLabel(clientName: string | null | undefined): string {
  return `ai:${(clientName || "mcp").trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 40)}`;
}
