import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../db";
import { ApiError } from "../errors";
import { recordAudit, withAudit, withAuditContext } from "../audit";
import { withTransaction } from "../transaction";
import { hasCapability, isReadOnly, type Actor } from "../permissions";
import {
  AI_SCOPE_READ,
  AI_SCOPE_WRITE,
  AI_SCOPES,
  ACCESS_TOKEN_TTL_SECONDS,
  AUTHORIZATION_CODE_TTL_SECONDS,
  CONFIRMATION_TTL_SECONDS,
  PENDING_OPERATION_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  isTrustedClient,
  issuer,
  mcpResourceUrl,
  sourceLabel,
  tokenSecret
} from "../ai/config";
import {
  TokenError,
  previewHash,
  randomToken,
  sha256,
  signAccessToken,
  verifyAccessToken,
  verifyPkce
} from "../ai/tokens";
import { entity } from "../ai/entities";
import { requireFound } from "./common";

// ---------------------------------------------------------------------------
// AI authorizations
// ---------------------------------------------------------------------------

const grantInput = z.object({
  userId: z.string().min(1),
  scopes: z.array(z.enum([AI_SCOPE_READ, AI_SCOPE_WRITE])).min(1).optional(),
  note: z.string().trim().max(500).optional(),
  revokeConnections: z.boolean().optional()
});

function normalizeRequestedScopes(requested: string[] | undefined): string[] {
  const scopes = [...new Set((requested ?? []).map((scope) => scope.trim()).filter(Boolean))];
  if (scopes.length === 0) return [AI_SCOPE_READ];
  for (const scope of scopes) {
    if (!AI_SCOPES.includes(scope as (typeof AI_SCOPES)[number])) {
      throw new ApiError(400, `Unknown scope: ${scope}.`);
    }
  }
  if (!scopes.includes(AI_SCOPE_READ)) throw new ApiError(400, "ai:data:read is required.");
  return scopes;
}

/** The stored consent scopes are the upper bound; current grant scopes can only reduce them. */
function effectiveScopes(stored: string[], grantScopes: string[]): string[] {
  const scopes = stored.filter((scope) => grantScopes.includes(scope));
  if (!scopes.includes(AI_SCOPE_READ)) {
    throw new ApiError(400, "The connection no longer permits ai:data:read.");
  }
  return [...new Set(scopes)];
}

function requireUserManager(actor: Actor): void {
  if (!hasCapability(actor, "user:manage")) {
    throw new ApiError(403, "Only the business administrator can manage AI authorizations.");
  }
}

async function loadTargetUser(actor: Actor, userId: string) {
  const [admin, user] = await Promise.all([
    requireFound(await prisma.user.findUnique({ where: { id: actor.id } }), "Account not found."),
    requireFound(await prisma.user.findUnique({ where: { id: userId } }), "User not found.")
  ]);
  if (user.orgId !== admin.orgId) throw new ApiError(403, "The account belongs to another organisation.");
  return user;
}

export async function grantAiAuthorization(actor: Actor, input: unknown) {
  requireUserManager(actor);
  const data = grantInput.parse(input);
  const user = await loadTargetUser(actor, data.userId);
  if (!user.isActive) throw new ApiError(400, "An inactive account cannot receive AI access.");
  if (isReadOnly({ id: user.id, name: user.name, role: user.role, canAccessRecipes: false, canAccessFinance: false })) {
    throw new ApiError(403, "The EXECUTIVE role is read-only and can never receive ai:data:write.");
  }
  const scopes = [...new Set(data.scopes ?? [AI_SCOPE_READ])];
  if (!scopes.includes(AI_SCOPE_READ)) throw new ApiError(400, "ai:data:read is required.");

  let writeDowngraded = false;
  return withAudit(
    async (tx) => {
      const authorization = await tx.aiAuthorization.upsert({
        where: { userId: user.id },
        update: {
          scopes,
          note: data.note,
          revokedAt: null,
          revokedById: null,
          grantedById: actor.id,
          grantedAt: new Date()
        },
        create: {
          userId: user.id,
          orgId: user.orgId,
          scopes,
          note: data.note,
          grantedById: actor.id
        }
      });

      // Removing ai:data:write must not leave a write-scoped connection alive.
      // Narrow every active grant and revoke its codes/tokens so the client
      // must re-consent before it can obtain a new token.
      if (!scopes.includes(AI_SCOPE_WRITE)) {
        const grants = await tx.aiOAuthGrant.findMany({
          where: { userId: user.id, revokedAt: null },
          select: { id: true, scopes: true }
        });
        const writeGrantIds = grants.filter((grant) => grant.scopes.includes(AI_SCOPE_WRITE)).map((grant) => grant.id);
        if (writeGrantIds.length > 0) {
          writeDowngraded = true;
          await tx.aiOAuthGrant.updateMany({
            where: { id: { in: writeGrantIds } },
            data: { scopes }
          });
          await tx.aiAuthorizationCode.updateMany({
            where: { grantId: { in: writeGrantIds }, usedAt: null },
            data: { usedAt: new Date() }
          });
          await tx.aiRefreshToken.updateMany({
            where: { grantId: { in: writeGrantIds }, revokedAt: null },
            data: { revokedAt: new Date() }
          });
          await tx.aiAccessToken.updateMany({
            where: { grantId: { in: writeGrantIds }, revokedAt: null },
            data: { revokedAt: new Date() }
          });
        }
      }

      return authorization;
    },
    (authorization) => ({
      actorId: actor.id,
      action: "ai.authorization.grant",
      entityType: "AiAuthorization",
      entityId: authorization.id,
      context: {
        userId: user.id,
        role: user.role,
        scopes,
        note: data.note ?? null,
        writeDowngraded
      }
    })
  );
}

export async function revokeAiAuthorization(actor: Actor, input: unknown) {
  requireUserManager(actor);
  const data = grantInput.pick({ userId: true, revokeConnections: true }).parse(input);
  const user = await loadTargetUser(actor, data.userId);
  const existing = requireFound(
    await prisma.aiAuthorization.findUnique({ where: { userId: user.id } }),
    "This account has no AI authorization."
  );

  return withTransaction(async (tx) => {
    const revoked = await tx.aiAuthorization.update({
      where: { id: existing.id },
      data: { revokedAt: new Date(), revokedById: actor.id }
    });
    if (data.revokeConnections) {
      await tx.aiOAuthGrant.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedById: actor.id }
      });
      const grants = await tx.aiOAuthGrant.findMany({ where: { userId: user.id }, select: { id: true } });
      const grantIds = grants.map((grant) => grant.id);
      await tx.aiRefreshToken.updateMany({
        where: { grantId: { in: grantIds }, revokedAt: null },
        data: { revokedAt: new Date() }
      });
      await tx.aiAccessToken.updateMany({
        where: { grantId: { in: grantIds }, revokedAt: null },
        data: { revokedAt: new Date() }
      });
    }
    await recordAudit(
      {
        actorId: actor.id,
        action: "ai.authorization.revoke",
        entityType: "AiAuthorization",
        entityId: revoked.id,
        context: { userId: user.id, revokeConnections: Boolean(data.revokeConnections) }
      },
      tx
    );
    return revoked;
  });
}

export async function listAiAuthorizations(actor: Actor) {
  requireUserManager(actor);
  const admin = requireFound(await prisma.user.findUnique({ where: { id: actor.id } }), "Account not found.");
  return prisma.user.findMany({
    where: { orgId: admin.orgId },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      isActive: true,
      aiAuthorization: true,
      aiOAuthGrants: {
        select: { id: true, clientId: true, scopes: true, createdAt: true, revokedAt: true, client: { select: { name: true } } }
      }
    }
  });
}

// ---------------------------------------------------------------------------
// OAuth 2.1 clients, grants and tokens
// ---------------------------------------------------------------------------

function validateRedirectUri(uri: string): string {
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new ApiError(400, "Each redirect URI must be an absolute URL.");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
    throw new ApiError(400, "Redirect URIs must use HTTPS, except for loopback development clients.");
  }
  if (parsed.hash) throw new ApiError(400, "Redirect URIs must not contain a fragment.");
  return uri;
}

const clientInput = z.object({
  client_name: z.string().trim().min(1).max(120),
  redirect_uris: z.array(z.string().min(1).max(500)).min(1).max(5)
});

export async function registerAiClient(input: unknown) {
  const data = clientInput.parse(input);
  const redirectUris = [...new Set(data.redirect_uris.map(validateRedirectUri))];
  const clientId = `rhema_${randomToken(18)}`;
  const client = await withAudit(
    (tx) => tx.aiClient.create({ data: { id: clientId, name: data.client_name, redirectUris } }),
    (created) => ({
      action: "ai.oauth.client.register",
      entityType: "AiClient",
      entityId: created.id,
      source: "oauth:register",
      context: { name: created.name, redirectUris: created.redirectUris }
    })
  );
  return { client_id: client.id, client_name: client.name, redirect_uris: client.redirectUris };
}

export async function getAiClient(clientId: string) {
  const client = requireFound(await prisma.aiClient.findUnique({ where: { id: clientId } }), "Unknown client.");
  if (!client.isActive) throw new ApiError(400, "This client is disabled.");
  return client;
}

export type GrantApprovalInput = {
  userId: string;
  clientId: string;
  redirectUri: string;
  requestedScopes: string[];
  codeChallenge: string;
};

export async function approveAiGrant(input: GrantApprovalInput) {
  const client = await getAiClient(input.clientId);
  if (!client.redirectUris.includes(input.redirectUri)) {
    throw new ApiError(400, "The redirect URI is not registered for this client.");
  }
  if (!input.codeChallenge || !/^[A-Za-z0-9\-._~]{43,128}$/.test(input.codeChallenge)) {
    throw new ApiError(400, "A valid PKCE S256 code challenge is required.");
  }
  const user = requireFound(await prisma.user.findUnique({ where: { id: input.userId } }), "User not found.");
  if (!user.isActive) throw new ApiError(403, "The account is inactive.");

  const authorization = await prisma.aiAuthorization.findUnique({ where: { userId: user.id } });
  const writeAllowed =
    !isReadOnly({ id: user.id, name: user.name, role: user.role, canAccessRecipes: false, canAccessFinance: false }) &&
    Boolean(
      authorization &&
        !authorization.revokedAt &&
        authorization.orgId === user.orgId &&
        authorization.scopes.includes(AI_SCOPE_WRITE)
    );
  const requested = normalizeRequestedScopes(input.requestedScopes);
  const accountScopes = [AI_SCOPE_READ, ...(writeAllowed ? [AI_SCOPE_WRITE] : [])];
  const scopes = requested.filter((scope) => accountScopes.includes(scope));
  const code = randomToken(32);

  const result = await withAudit(
    async (tx) => {
      const grant = await tx.aiOAuthGrant.upsert({
        where: { userId_clientId: { userId: user.id, clientId: client.id } },
        update: { scopes, revokedAt: null, revokedById: null },
        create: { userId: user.id, clientId: client.id, orgId: user.orgId, scopes }
      });
      // A new consent is authoritative. Any older code or token for this
      // connection must not survive a scope change or a re-consent.
      await tx.aiAuthorizationCode.updateMany({
        where: { grantId: grant.id, usedAt: null },
        data: { usedAt: new Date() }
      });
      await tx.aiRefreshToken.updateMany({
        where: { grantId: grant.id, revokedAt: null },
        data: { revokedAt: new Date() }
      });
      await tx.aiAccessToken.updateMany({
        where: { grantId: grant.id, revokedAt: null },
        data: { revokedAt: new Date() }
      });
      const authorizationCode = await tx.aiAuthorizationCode.create({
        data: {
          codeHash: sha256(code),
          grantId: grant.id,
          redirectUri: input.redirectUri,
          scopes,
          codeChallenge: input.codeChallenge,
          codeChallengeMethod: "S256",
          expiresAt: new Date(Date.now() + AUTHORIZATION_CODE_TTL_SECONDS * 1000)
        }
      });
      return { grant, authorizationCode };
    },
    ({ grant }) => ({
      actorId: user.id,
      action: "ai.oauth.grant",
      entityType: "AiOAuthGrant",
      entityId: grant.id,
      source: "oauth:authorize",
      context: {
        clientId: client.id,
        clientName: client.name,
        clientTrusted: isTrustedClient(client.id),
        scopes,
        requestedScopes: requested
      }
    })
  );

  return {
    code,
    scopes: result.grant.scopes,
    writeAllowed,
    redirectUri: input.redirectUri,
    state: null as string | null
  };
}

function issueAccessToken(
  grant: { id: string; userId: string; orgId: string; clientId: string },
  scopes: string[]
) {
  return signAccessToken(
    {
      iss: issuer(),
      aud: mcpResourceUrl(),
      sub: grant.userId,
      org: grant.orgId,
      scope: scopes.join(" "),
      client_id: grant.clientId,
      gid: grant.id,
      jti: randomToken(16)
    },
    tokenSecret(),
    ACCESS_TOKEN_TTL_SECONDS
  );
}

async function createRefreshToken(
  tx: Prisma.TransactionClient,
  grantId: string,
  scopes: string[]
): Promise<{ id: string; token: string; expiresAt: Date }> {
  const token = randomToken(48);
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000);
  const created = await tx.aiRefreshToken.create({
    data: { grantId, tokenHash: sha256(token), scopes, expiresAt }
  });
  return { id: created.id, token, expiresAt };
}

async function recordAccessToken(
  tx: Prisma.TransactionClient,
  grantId: string,
  refreshTokenId: string,
  access: ReturnType<typeof issueAccessToken>
): Promise<void> {
  await tx.aiAccessToken.create({
    data: {
      jti: access.claims.jti,
      grantId,
      refreshTokenId,
      expiresAt: new Date(access.claims.exp * 1000)
    }
  });
}

const tokenInput = z.object({
  grant_type: z.string(),
  code: z.string().optional(),
  redirect_uri: z.string().optional(),
  code_verifier: z.string().optional(),
  client_id: z.string().min(1),
  refresh_token: z.string().optional()
});

export async function exchangeAuthorizationCode(raw: unknown) {
  const data = tokenInput.parse(raw);
  if (data.grant_type !== "authorization_code") throw new ApiError(400, "Unsupported grant type.");
  if (!data.code || !data.redirect_uri || !data.code_verifier) {
    throw new ApiError(400, "code, redirect_uri and code_verifier are required.");
  }

  const record = await prisma.aiAuthorizationCode.findUnique({
    where: { codeHash: sha256(data.code) },
    include: { grant: { include: { client: true } } }
  });
  if (!record || record.usedAt) throw new ApiError(400, "The authorization code is invalid or already used.");
  if (record.expiresAt.getTime() <= Date.now()) throw new ApiError(400, "The authorization code has expired.");
  if (record.redirectUri !== data.redirect_uri) throw new ApiError(400, "The redirect URI does not match.");
  if (record.grant.clientId !== data.client_id) throw new ApiError(400, "The client does not match the authorization code.");
  if (record.grant.revokedAt) throw new ApiError(400, "The AI connection has been revoked.");
  if (!record.grant.client.isActive) throw new ApiError(400, "This client is disabled.");
  if (record.codeChallengeMethod !== "S256" || !verifyPkce(data.code_verifier, record.codeChallenge)) {
    throw new ApiError(400, "The PKCE code verifier is invalid.");
  }

  const grant = record.grant;
  // The code's stored scopes are the consent. The current grant may only
  // reduce them; it can never expand an outstanding authorization code.
  const scopes = effectiveScopes(record.scopes, grant.scopes);
  const access = issueAccessToken(grant, scopes);
  const issued = await withAudit(
    async (tx) => {
      const claimed = await tx.aiAuthorizationCode.updateMany({
        where: { id: record.id, usedAt: null },
        data: { usedAt: new Date() }
      });
      if (claimed.count !== 1) throw new ApiError(400, "The authorization code is invalid or already used.");
      const refresh = await createRefreshToken(tx, grant.id, scopes);
      await recordAccessToken(tx, grant.id, refresh.id, access);
      return refresh;
    },
    () => ({
      actorId: grant.userId,
      action: "ai.oauth.token",
      entityType: "AiOAuthGrant",
      entityId: grant.id,
      source: sourceLabel(grant.clientId),
      context: {
        clientId: grant.clientId,
        clientName: grant.client.name,
        clientTrusted: isTrustedClient(grant.clientId),
        scopes,
        grantType: "authorization_code"
      }
    })
  );

  return {
    access_token: access.token,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: issued.token,
    scope: scopes.join(" ")
  };
}

export async function refreshAccessToken(raw: unknown) {
  const data = tokenInput.parse(raw);
  if (data.grant_type !== "refresh_token") throw new ApiError(400, "Unsupported grant type.");
  if (!data.refresh_token) throw new ApiError(400, "refresh_token is required.");

  const record = await prisma.aiRefreshToken.findUnique({
    where: { tokenHash: sha256(data.refresh_token) },
    include: { grant: { include: { client: true } } }
  });
  if (!record || record.revokedAt) throw new ApiError(400, "The refresh token is invalid or has been used.");
  if (record.expiresAt.getTime() <= Date.now()) throw new ApiError(400, "The refresh token has expired.");
  if (record.grant.revokedAt) throw new ApiError(400, "The AI connection has been revoked.");
  if (!record.grant.client.isActive) throw new ApiError(400, "This client is disabled.");
  if (record.grant.clientId !== data.client_id) throw new ApiError(400, "The client does not match the refresh token.");

  const grant = record.grant;
  const scopes = effectiveScopes(record.scopes, grant.scopes);
  const access = issueAccessToken(grant, scopes);
  const rotated = await withAudit(
    async (tx) => {
      const next = await createRefreshToken(tx, grant.id, scopes);
      const claimed = await tx.aiRefreshToken.updateMany({
        where: { id: record.id, revokedAt: null },
        data: { revokedAt: new Date() }
      });
      if (claimed.count !== 1) throw new ApiError(400, "The refresh token is invalid or has been used.");
      await tx.aiRefreshToken.update({ where: { id: record.id }, data: { rotatedToId: next.id } });
      // A rotated refresh token must not leave its access token usable.
      await tx.aiAccessToken.updateMany({
        where: { refreshTokenId: record.id, revokedAt: null },
        data: { revokedAt: new Date() }
      });
      await recordAccessToken(tx, grant.id, next.id, access);
      return next;
    },
    () => ({
      actorId: grant.userId,
      action: "ai.oauth.token.refresh",
      entityType: "AiOAuthGrant",
      entityId: grant.id,
      source: sourceLabel(grant.clientId),
      context: {
        clientId: grant.clientId,
        clientName: grant.client.name,
        clientTrusted: isTrustedClient(grant.clientId),
        scopes,
        grantType: "refresh_token"
      }
    })
  );

  return {
    access_token: access.token,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: rotated.token,
    scope: scopes.join(" ")
  };
}

export async function revokeOAuthGrant(actor: Actor, grantId: string) {
  const grant = requireFound(
    await prisma.aiOAuthGrant.findUnique({ where: { id: grantId }, include: { client: true } }),
    "AI connection not found."
  );
  const sameOrg = Boolean(actor.orgId && grant.orgId === actor.orgId);
  if (grant.userId !== actor.id && !(hasCapability(actor, "user:manage") && sameOrg)) {
    throw new ApiError(403, "You cannot revoke another account's AI connection.");
  }
  return withAudit(
    async (tx) => {
      const revoked = await tx.aiOAuthGrant.update({
        where: { id: grant.id },
        data: { revokedAt: new Date(), revokedById: actor.id }
      });
      await tx.aiAuthorizationCode.updateMany({
        where: { grantId: grant.id, usedAt: null },
        data: { usedAt: new Date() }
      });
      await tx.aiRefreshToken.updateMany({
        where: { grantId: grant.id, revokedAt: null },
        data: { revokedAt: new Date() }
      });
      await tx.aiAccessToken.updateMany({
        where: { grantId: grant.id, revokedAt: null },
        data: { revokedAt: new Date() }
      });
      return revoked;
    },
    () => ({
      actorId: actor.id,
      action: "ai.oauth.revoke",
      entityType: "AiOAuthGrant",
      entityId: grant.id,
      context: {
        userId: grant.userId,
        clientId: grant.clientId,
        clientName: grant.client.name,
        clientTrusted: isTrustedClient(grant.clientId)
      }
    })
  );
}

export async function revokeRefreshToken(rawToken: string, clientId?: string) {
  const record = await prisma.aiRefreshToken.findUnique({
    where: { tokenHash: sha256(rawToken) },
    include: { grant: { include: { client: true } } }
  });
  if (!record || (clientId && record.grant.clientId !== clientId)) return { revoked: false };
  await withAudit(
    async (tx) => {
      await tx.aiRefreshToken.updateMany({
        where: { id: record.id, revokedAt: null },
        data: { revokedAt: new Date() }
      });
      // An access token must not survive revocation of the refresh token
      // that issued it.
      await tx.aiAccessToken.updateMany({
        where: { refreshTokenId: record.id, revokedAt: null },
        data: { revokedAt: new Date() }
      });
    },
    () => ({
      actorId: record.grant.userId,
      action: "ai.oauth.revoke",
      entityType: "AiOAuthGrant",
      entityId: record.grantId,
      source: sourceLabel(record.grant.clientId),
      context: {
        clientId: record.grant.clientId,
        clientName: record.grant.client.name,
        clientTrusted: isTrustedClient(record.grant.clientId),
        scope: "refresh_token"
      }
    })
  );
  return { revoked: true };
}

export async function revokeAccessToken(rawToken: string, clientId?: string) {
  let claims;
  try {
    claims = verifyAccessToken(rawToken, {
      issuer: issuer(),
      audience: mcpResourceUrl(),
      secret: tokenSecret()
    });
  } catch (error) {
    if (error instanceof TokenError) return { revoked: false };
    throw error;
  }
  const record = await prisma.aiAccessToken.findUnique({
    where: { jti: claims.jti },
    include: { grant: { include: { client: true } } }
  });
  if (!record || (clientId && record.grant.clientId !== clientId)) return { revoked: false };
  await withAudit(
    async (tx) => {
      await tx.aiAccessToken.updateMany({
        where: { id: record.id, revokedAt: null },
        data: { revokedAt: new Date() }
      });
    },
    () => ({
      actorId: record.grant.userId,
      action: "ai.oauth.revoke",
      entityType: "AiOAuthGrant",
      entityId: record.grantId,
      source: sourceLabel(record.grant.clientId),
      context: {
        clientId: record.grant.clientId,
        clientName: record.grant.client.name,
        clientTrusted: isTrustedClient(record.grant.clientId),
        scope: "access_token"
      }
    })
  );
  return { revoked: true };
}


// ---------------------------------------------------------------------------
// Pending operations
// ---------------------------------------------------------------------------
export type OperationAction = "create" | "update";
export const CREATE_ACTION: OperationAction = "create";
export const UPDATE_ACTION: OperationAction = "update";

export type OperationInput = {
  entity: string;
  action: OperationAction;
  id?: string;
  values?: unknown;
};

export type PreviewRow = {
  index: number;
  entity: string;
  action: string;
  id?: string;
  status: "CREATE" | "UPDATE" | "SKIP" | "ERROR";
  error?: string;
  before?: unknown;
  after?: unknown;
  values?: unknown;
  sheetName?: string;
  rowNumber?: number;
};

export type PreviewSummary = {
  total: number;
  create: number;
  update: number;
  skip: number;
  error: number;
};

export type PendingOperationInput = {
  kind: "bulk" | "import";
  operations: OperationInput[];
  rows: PreviewRow[];
  summary: PreviewSummary;
  actor: Actor;
  orgId: string;
  clientId?: string | null;
  clientName?: string | null;
  clientTrusted?: boolean;
  grantId?: string | null;
  requestId: string;
  idempotencyKey?: string | null;
  importBatchId?: string | null;
  expiresAt?: Date;
  replaceOperationId?: string;
};

class RollbackPreview extends Error {}

export async function dryRun<T>(work: () => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await withTransaction(async () => {
      result = await work();
      throw new RollbackPreview();
    }, { timeout: 20000 });
  } catch (error) {
    if (!(error instanceof RollbackPreview)) throw error;
  }
  return result as T;
}

export async function prepareBulkOperation(
  actor: Actor,
  input: {
    operations: unknown;
    summary?: string;
    idempotencyKey?: string;
    orgId: string;
    clientId?: string | null;
    clientName?: string | null;
    clientTrusted?: boolean;
    grantId?: string | null;
    requestId: string;
  }
) {
  if (isReadOnly(actor)) throw new ApiError(403, "The EXECUTIVE role is read-only.");
  if (actor.orgId && actor.orgId !== input.orgId) {
    throw new ApiError(403, "The operation belongs to another organisation.");
  }
  const parsed = z
    .array(
      z.object({
        entity: z.string().min(1),
        action: z.enum(["create", "update"]),
        id: z.string().min(1).optional(),
        values: z.unknown().optional()
      })
    )
    .min(1)
    .max(500)
    .parse(input.operations);

  if (input.idempotencyKey) {
    const existing = await prisma.aiPendingOperation.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) {
      if (existing.userId !== actor.id || existing.orgId !== input.orgId) {
        throw new ApiError(409, "That idempotency key belongs to another operation.");
      }
      return describePendingOperation(existing);
    }
  }

  const rows: PreviewRow[] = [];
  const seen = new Set<string>();

  for (const [index, operation] of parsed.entries()) {
    const definition = entity(operation.entity);
    if (!definition.writeCapability || !definition.create) {
      rows.push({ index, entity: operation.entity, action: operation.action, status: "ERROR", error: "This entity cannot be written through AI." });
      continue;
    }
    if (!hasCapability(actor, definition.writeCapability)) {
      rows.push({ index, entity: operation.entity, action: operation.action, status: "ERROR", error: "Your existing role does not permit this operation." });
      continue;
    }
    if (definition.consequential) {
      rows.push({ index, entity: operation.entity, action: operation.action, status: "ERROR", error: "This entity requires a dedicated consequential-change workflow." });
      continue;
    }
    if (operation.action === "update" && !operation.id) {
      rows.push({ index, entity: operation.entity, action: operation.action, status: "ERROR", error: "An id is required to update a record." });
      continue;
    }
    if (operation.action === "update" && !definition.update) {
      rows.push({ index, entity: operation.entity, action: operation.action, status: "ERROR", error: "This entity does not support updates through AI." });
      continue;
    }
    const naturalKey = definition.naturalKey && operation.values && typeof operation.values === "object"
      ? definition.naturalKey.map((key) => `${key}=${String((operation.values as Record<string, unknown>)[key] ?? "")}`).join("|")
      : null;
    if (naturalKey) {
      if (seen.has(`${operation.entity}:${naturalKey}`)) {
        rows.push({ index, entity: operation.entity, action: operation.action, status: "ERROR", error: "Duplicate operation for the same record in this batch." });
        continue;
      }
      seen.add(`${operation.entity}:${naturalKey}`);
    }

    try {
      if (operation.action === "create") {
        const after = await dryRun(() => definition.create!(actor, operation.values ?? {}));
        rows.push({ index, entity: operation.entity, action: CREATE_ACTION, status: "CREATE", after, values: operation.values });
      } else {
        const before = definition.get ? await definition.get(actor, operation.id!) : null;
        const after = await dryRun(() => definition.update!(actor, operation.id!, operation.values ?? {}));
        rows.push({ index, entity: operation.entity, action: UPDATE_ACTION, id: operation.id, status: "UPDATE", before, after, values: operation.values });
      }
    } catch (error) {
      rows.push({
        index,
        entity: operation.entity,
        action: operation.action,
        id: operation.id,
        status: "ERROR",
        error: error instanceof ApiError ? error.message : "The proposed change failed validation."
      });
    }
  }

  const summary = summarize(rows);
  return createPendingOperation({
    kind: "bulk",
    operations: parsed as OperationInput[],
    rows,
    summary,
    actor,
    orgId: input.orgId,
    clientId: input.clientId,
    grantId: input.grantId,
    requestId: input.requestId,
    idempotencyKey: input.idempotencyKey,
    importBatchId: null
  });
}

export function summarize(rows: PreviewRow[]): PreviewSummary {
  return {
    total: rows.length,
    create: rows.filter((row) => row.status === "CREATE").length,
    update: rows.filter((row) => row.status === "UPDATE").length,
    skip: rows.filter((row) => row.status === "SKIP").length,
    error: rows.filter((row) => row.status === "ERROR").length
  };
}

export async function createPendingOperation(input: PendingOperationInput) {
  const expiresAt = input.expiresAt ?? new Date(Date.now() + PENDING_OPERATION_TTL_SECONDS * 1000);
  const hashPayload = JSON.parse(
    JSON.stringify({ operations: input.operations, rows: input.rows, summary: input.summary })
  ) as { operations: Prisma.InputJsonValue; rows: Prisma.InputJsonValue; summary: Prisma.InputJsonValue };
  const hash = previewHash(hashPayload);
  const summaryText =
    input.kind === "import"
      ? `Excel import: ${input.summary.create} create, ${input.summary.update} update, ${input.summary.skip} skip, ${input.summary.error} error`
      : `Bulk change: ${input.summary.create} create, ${input.summary.update} update, ${input.summary.skip} skip, ${input.summary.error} error`;

  const operation = await withAudit(
    (tx) => {
      const data = {
        orgId: input.orgId,
        userId: input.actor.id,
        clientId: input.clientId ?? null,
        grantId: input.grantId ?? null,
        kind: input.kind,
        summary: summaryText,
        payload: { operations: hashPayload.operations },
        preview: { rows: hashPayload.rows, summary: hashPayload.summary },
        previewHash: hash,
        requestId: input.requestId,
        idempotencyKey: input.idempotencyKey ?? null,
        importBatchId: input.importBatchId ?? null,
        expiresAt
      };
      if (input.replaceOperationId) {
        return tx.aiPendingOperation.update({
          where: { id: input.replaceOperationId },
          data: {
            ...data,
            status: "PENDING",
            confirmedAt: null,
            confirmedById: null,
            confirmationExpiresAt: null,
            committedAt: null,
            cancelledAt: null,
            result: Prisma.JsonNull
          }
        });
      }
      return tx.aiPendingOperation.create({ data });
    },
    (created) => ({
      actorId: input.actor.id,
      action: "ai.operation.prepare",
      entityType: "AiPendingOperation",
      entityId: created.id,
      source: input.clientId ? "ai:mcp" : "web",
      requestId: input.requestId,
      context: {
        kind: input.kind,
        summary: input.summary,
        previewHash: hash,
        importBatchId: input.importBatchId ?? null
      }
    })
  );
  return describePendingOperation(operation);
}

export type PendingOperationView = {
  id: string;
  status: string;
  summary: string;
  preview: unknown;
  previewHash: string;
  expiresAt: string;
  confirmedAt: string | null;
  confirmationExpiresAt: string | null;
  reviewUrl: string;
  committedAt: string | null;
  result: unknown;
  kind: string;
  importBatchId: string | null;
  isOwner?: boolean;
};

export function describePendingOperation(operation: {
  id: string;
  status: string;
  summary: string;
  preview: unknown;
  previewHash: string;
  expiresAt: Date;
  confirmedAt: Date | null;
  confirmationExpiresAt: Date | null;
  committedAt: Date | null;
  result: unknown;
  kind: string;
  importBatchId: string | null;
}): PendingOperationView {
  const base = process.env.AI_PUBLIC_BASE_URL || process.env.AUTH_URL || "";
  const status =
    operation.status === "PENDING" && operation.expiresAt.getTime() <= Date.now() ? "EXPIRED" : operation.status;
  return {
    id: operation.id,
    status,
    summary: operation.summary,
    preview: operation.preview,
    previewHash: operation.previewHash,
    expiresAt: operation.expiresAt.toISOString(),
    confirmedAt: operation.confirmedAt?.toISOString() ?? null,
    confirmationExpiresAt: operation.confirmationExpiresAt?.toISOString() ?? null,
    reviewUrl: `${base.replace(/\/+$/, "")}/ai/pending/${operation.id}`,
    committedAt: operation.committedAt?.toISOString() ?? null,
    result: operation.result,
    kind: operation.kind,
    importBatchId: operation.importBatchId
  };
}

export async function getPendingOperation(actor: Actor, id: string) {
  const operation = requireFound(await prisma.aiPendingOperation.findUnique({ where: { id } }), "Pending operation not found.");
  if (actor.orgId && operation.orgId !== actor.orgId) {
    throw new ApiError(403, "This operation belongs to another organisation.");
  }
  if (operation.userId !== actor.id && !hasCapability(actor, "audit:read")) {
    throw new ApiError(403, "You cannot view another account's pending operation.");
  }
  return { ...describePendingOperation(operation), isOwner: operation.userId === actor.id };
}

export async function confirmPendingOperation(actor: Actor, id: string) {
  const operation = requireFound(await prisma.aiPendingOperation.findUnique({ where: { id } }), "Pending operation not found.");
  if (actor.orgId && operation.orgId !== actor.orgId) {
    throw new ApiError(403, "This operation belongs to another organisation.");
  }
  if (operation.userId !== actor.id) throw new ApiError(403, "Only the authenticated owner can confirm this operation.");
  if (operation.status !== "PENDING") throw new ApiError(409, `This operation is ${operation.status.toLowerCase()}.`);
  if (operation.expiresAt.getTime() <= Date.now()) {
    throw new ApiError(410, "This operation has expired.");
  }
  const confirmed = await withAudit(
    (tx) =>
      tx.aiPendingOperation.update({
        where: { id },
        data: {
          status: "CONFIRMED",
          confirmedAt: new Date(),
          confirmedById: actor.id,
          confirmationExpiresAt: new Date(Date.now() + CONFIRMATION_TTL_SECONDS * 1000)
        }
      }),
    (updated) => ({
      actorId: actor.id,
      action: "ai.operation.confirm",
      entityType: "AiPendingOperation",
      entityId: updated.id,
      source: "web",
      requestId: updated.requestId,
      context: { previewHash: updated.previewHash, summary: updated.summary }
    })
  );
  return describePendingOperation(confirmed);
}

export async function cancelPendingOperation(actor: Actor, id: string) {
  const operation = requireFound(await prisma.aiPendingOperation.findUnique({ where: { id } }), "Pending operation not found.");
  if (actor.orgId && operation.orgId !== actor.orgId) {
    throw new ApiError(403, "This operation belongs to another organisation.");
  }
  if (operation.userId !== actor.id) throw new ApiError(403, "Only the authenticated owner can cancel this operation.");
  if (!["PENDING", "CONFIRMED"].includes(operation.status)) {
    throw new ApiError(409, `This operation is ${operation.status.toLowerCase()}.`);
  }
  const cancelled = await withAudit(
    (tx) =>
      tx.aiPendingOperation.update({
        where: { id },
        data: { status: "CANCELLED", cancelledAt: new Date() }
      }),
    (updated) => ({
      actorId: actor.id,
      action: "ai.operation.cancel",
      entityType: "AiPendingOperation",
      entityId: updated.id,
      source: "web",
      requestId: updated.requestId
    })
  );
  return describePendingOperation(cancelled);
}

export type CommitInput = {
  actor: Actor;
  orgId: string;
  clientId?: string | null;
  clientName?: string | null;
  clientTrusted?: boolean;
  grantId?: string | null;
  requestId: string;
  source: string;
  previewHash?: string;
};

export async function commitPendingOperation(id: string, input: CommitInput) {
  const operation = requireFound(await prisma.aiPendingOperation.findUnique({ where: { id } }), "Pending operation not found.");
  if (operation.userId !== input.actor.id) throw new ApiError(403, "This operation belongs to another account.");
  if (operation.orgId !== input.orgId) throw new ApiError(403, "This operation belongs to another organisation.");
  if (operation.clientId && input.clientId && operation.clientId !== input.clientId) {
    throw new ApiError(403, "This operation was prepared for a different AI client.");
  }
  if (operation.grantId && input.grantId && operation.grantId !== input.grantId) {
    throw new ApiError(403, "This operation was prepared for a different AI connection.");
  }
  if (operation.status === "COMMITTED") {
    return { replayed: true, ...describePendingOperation(operation) };
  }
  if (operation.status !== "CONFIRMED" || !operation.confirmedAt) {
    throw new ApiError(409, "A human must review and confirm this operation before it can be committed.");
  }
  if (operation.confirmedById !== input.actor.id) {
    throw new ApiError(403, "The confirmation belongs to another account.");
  }
  if (input.clientId) {
    const authorization = await prisma.aiAuthorization.findUnique({ where: { userId: input.actor.id } });
    if (
      !authorization ||
      authorization.revokedAt ||
      authorization.orgId !== input.orgId ||
      !authorization.scopes.includes(AI_SCOPE_WRITE)
    ) {
      throw new ApiError(403, "AI write authorization is no longer active.");
    }
  }
  const now = Date.now();
  if (operation.expiresAt.getTime() <= now) throw new ApiError(410, "This operation has expired.");
  if (!operation.confirmationExpiresAt || operation.confirmationExpiresAt.getTime() <= now) {
    throw new ApiError(410, "The human confirmation has expired. Prepare the operation again.");
  }
  if (input.previewHash && input.previewHash !== operation.previewHash) {
    throw new ApiError(409, "The preview hash does not match the prepared operation.");
  }
  const recomputed = previewHash({
    operations: (operation.payload as { operations: unknown }).operations,
    rows: (operation.preview as { rows: unknown }).rows,
    summary: (operation.preview as { summary: unknown }).summary
  });
  if (recomputed !== operation.previewHash) {
    throw new ApiError(409, "The prepared operation was changed after confirmation.");
  }

  const payload = operation.payload as { operations: OperationInput[] };
  const preview = operation.preview as { rows: PreviewRow[]; summary: PreviewSummary };
  if (preview.summary.error > 0 && operation.kind !== "import") {
    throw new ApiError(409, "The prepared operation contains errors. Correct them and prepare it again.");
  }
  const rows = preview.rows.filter((row) => row.status === "CREATE" || row.status === "UPDATE");

  const committed = await withTransaction(
    async (tx) => {
      const claimed = await tx.aiPendingOperation.updateMany({
        where: { id, status: "CONFIRMED", confirmedAt: { not: null } },
        data: { status: "COMMITTED", committedAt: new Date() }
      });
      if (claimed.count !== 1) {
        throw new ApiError(409, "This operation was already committed or is no longer confirmed.");
      }

      const changes: Array<Record<string, unknown>> = [];
      for (const row of rows) {
        const definition = entity(row.entity);
        if (!definition.writeCapability || !hasCapability(input.actor, definition.writeCapability)) {
          throw new ApiError(403, "Your existing role does not permit this operation.");
        }
        const operationInput = payload.operations[row.index];
        if (!operationInput) throw new ApiError(409, "The prepared operation is incomplete.");
        const result = await withAuditContext(
          {
            source: input.source,
            requestId: input.requestId,
            orgId: input.orgId,
            operationId: id,
            importBatchId: operation.importBatchId ?? undefined,
            confirmationId: id,
            before: row.before,
            extra: { bulkIndex: row.index }
          },
          async () => {
            if (row.status === "CREATE") return definition.create!(input.actor, operationInput.values ?? {});
            return definition.update!(input.actor, operationInput.id!, operationInput.values ?? {});
          }
        );
        const entityId =
          result && typeof result === "object" && "id" in result ? String((result as { id: unknown }).id) : null;
        changes.push({
          index: row.index,
          entity: row.entity,
          action: row.action,
          entityId,
          before: row.before ?? null,
          after: result
        });
        if (operation.importBatchId) {
          await tx.aiImportRow.updateMany({
            where: { batchId: operation.importBatchId, sheetName: row.sheetName, rowNumber: row.rowNumber },
            data: { status: "COMMITTED", entityId }
          });
        }
      }

      await recordAudit(
        {
          actorId: input.actor.id,
          action: "ai.operation.commit",
          entityType: "AiPendingOperation",
          entityId: id,
          source: input.source,
          requestId: input.requestId,
          context: {
            orgId: input.orgId,
            operationId: id,
            confirmationId: id,
            importBatchId: operation.importBatchId,
            summary: preview.summary,
            previewHash: operation.previewHash,
            changes
          } as Prisma.InputJsonValue
        },
        tx
      );

      if (operation.importBatchId) {
        await tx.aiImportBatch.update({
          where: { id: operation.importBatchId },
          data: { status: "COMMITTED", committedAt: new Date() }
        });
      }

      const result = { committedRows: rows.length, changes };
      const updated = await tx.aiPendingOperation.update({
        where: { id },
        data: { result: result as Prisma.InputJsonValue }
      });
      return updated;
    },
    { timeout: 60000, maxWait: 10000 }
  );

  return { replayed: false, ...describePendingOperation(committed) };
}

export async function operationStatus(actor: Actor, id: string) {
  const operation = requireFound(await prisma.aiPendingOperation.findUnique({ where: { id } }), "Pending operation not found.");
  if (actor.orgId && operation.orgId !== actor.orgId) {
    throw new ApiError(403, "This operation belongs to another organisation.");
  }
  if (operation.userId !== actor.id && !hasCapability(actor, "audit:read")) {
    throw new ApiError(403, "You cannot view another account's operation.");
  }
  const audit = await prisma.auditEvent.findMany({
    where: {
      orgId: operation.orgId,
      OR: [
        { entityType: "AiPendingOperation", entityId: id },
        { requestId: operation.requestId },
        { context: { path: ["operationId"], equals: id } }
      ]
    },
    orderBy: { createdAt: "asc" },
    include: { actor: { select: { id: true, name: true, role: true } } }
  });
  return { operation: describePendingOperation(operation), audit };
}
