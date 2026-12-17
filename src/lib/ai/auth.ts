import { prisma } from "../db";
import { visibleDivisionIds } from "../access";
import { isReadOnly, type Actor } from "../permissions";
import { AI_SCOPE_READ, AI_SCOPE_WRITE, isTrustedClient, issuer, mcpResourceUrl, tokenSecret } from "./config";
import { TokenError, verifyAccessToken } from "./tokens";

export class AiAuthError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status = 401) {
    super(message);
    this.name = "AiAuthError";
    this.code = code;
    this.status = status;
  }
}

export type AiPrincipal = {
  actor: Actor;
  orgId: string;
  client: { id: string; name: string; trusted: boolean };
  grantId: string;
  scopes: string[];
  grantScopes: string[];
  requestId: string;
  tokenId: string;
};

export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

export async function resolveAiPrincipal(request: Request): Promise<AiPrincipal> {
  const token = bearerToken(request);
  if (!token) throw new AiAuthError("unauthorized", "A bearer access token is required.");

  let claims;
  try {
    claims = verifyAccessToken(token, {
      issuer: issuer(),
      audience: mcpResourceUrl(),
      secret: tokenSecret()
    });
  } catch (error) {
    if (error instanceof TokenError) throw new AiAuthError(error.code, error.message);
    throw error;
  }

  const accessToken = await prisma.aiAccessToken.findUnique({ where: { jti: claims.jti } });
  if (
    !accessToken ||
    accessToken.grantId !== claims.gid ||
    accessToken.revokedAt ||
    accessToken.expiresAt.getTime() <= Date.now()
  ) {
    throw new AiAuthError("invalid_token", "The access token has been revoked or is no longer valid.");
  }

  const grant = await prisma.aiOAuthGrant.findUnique({
    where: { id: claims.gid },
    include: { user: true, client: true }
  });
  if (!grant || grant.revokedAt) throw new AiAuthError("invalid_token", "The AI authorization has been revoked.");
  if (!grant.client.isActive) throw new AiAuthError("invalid_token", "The AI client is disabled.");
  if (grant.userId !== claims.sub || grant.userId !== grant.user.id) {
    throw new AiAuthError("invalid_token", "The access token principal does not match the authorization.");
  }
  if (!grant.user.isActive) throw new AiAuthError("invalid_token", "The account is inactive.");
  if (grant.orgId !== claims.org || grant.user.orgId !== claims.org) {
    throw new AiAuthError("invalid_token", "The organisation does not match the authorization.");
  }

  const tokenScopes = claims.scope.split(/\s+/).filter(Boolean);
  if (tokenScopes.some((scope) => !grant.scopes.includes(scope))) {
    throw new AiAuthError("invalid_token", "The access token requests scopes that were not granted.");
  }
  if (!tokenScopes.includes(AI_SCOPE_READ)) {
    throw new AiAuthError("insufficient_scope", "The ai:data:read scope is required.", 403);
  }

  return {
    actor: {
      id: grant.user.id,
      name: grant.user.name,
      role: grant.user.role,
      canAccessRecipes: grant.user.canAccessRecipes,
      canAccessFinance: grant.user.canAccessFinance,
      orgId: grant.user.orgId
    },
    orgId: grant.orgId,
    client: { id: grant.client.id, name: grant.client.name, trusted: isTrustedClient(grant.client.id) },
    grantId: grant.id,
    scopes: tokenScopes,
    grantScopes: grant.scopes,
    requestId: claims.jti,
    tokenId: claims.jti
  };
}

export type AiWriteDecision = {
  role: Actor["role"];
  tokenScopes: string[];
  grantScopes: string[];
  authorization: { scopes: string[]; revokedAt: Date | null; orgId: string } | null;
  orgId: string;
};

/** Pure authorization rule shared by the gateway and its unit tests. */
export function evaluateAiWrite(decision: AiWriteDecision): { allowed: boolean; reason?: string } {
  if (decision.role === "EXECUTIVE") {
    return { allowed: false, reason: "The EXECUTIVE role is read-only." };
  }
  if (!decision.tokenScopes.includes(AI_SCOPE_WRITE)) {
    return { allowed: false, reason: "The access token does not carry ai:data:write." };
  }
  if (!decision.grantScopes.includes(AI_SCOPE_WRITE)) {
    return { allowed: false, reason: "The AI connection was not granted ai:data:write." };
  }
  const authorization = decision.authorization;
  if (!authorization || authorization.revokedAt) {
    return { allowed: false, reason: "This account has no active AI-write authorization." };
  }
  if (authorization.orgId !== decision.orgId) {
    return { allowed: false, reason: "The AI-write authorization belongs to another organisation." };
  }
  if (!authorization.scopes.includes(AI_SCOPE_WRITE)) {
    return { allowed: false, reason: "The AI-write authorization does not include ai:data:write." };
  }
  return { allowed: true };
}

export async function assertAiWrite(principal: AiPrincipal): Promise<void> {
  if (isReadOnly(principal.actor)) {
    throw new AiAuthError("forbidden", "The EXECUTIVE role is read-only.", 403);
  }
  const authorization = await prisma.aiAuthorization.findUnique({
    where: { userId: principal.actor.id }
  });
  const decision = evaluateAiWrite({
    role: principal.actor.role,
    tokenScopes: principal.scopes,
    grantScopes: principal.grantScopes,
    authorization: authorization
      ? { scopes: authorization.scopes, revokedAt: authorization.revokedAt, orgId: authorization.orgId }
      : null,
    orgId: principal.orgId
  });
  if (!decision.allowed) throw new AiAuthError("forbidden", decision.reason ?? "AI writes are not authorized.", 403);
}

export async function aiAuthorizationFor(userId: string, orgId?: string) {
  const authorization = await prisma.aiAuthorization.findUnique({ where: { userId } });
  if (!authorization || authorization.revokedAt) return null;
  if (orgId && authorization.orgId !== orgId) return null;
  return authorization;
}

export async function principalSummary(principal: AiPrincipal) {
  const visibleIds = await visibleDivisionIds(principal.actor);
  const [authorization, divisions] = await Promise.all([
    aiAuthorizationFor(principal.actor.id, principal.orgId),
    prisma.division.findMany({
      where: {
        orgId: principal.orgId,
        isActive: true,
        ...(visibleIds === null ? {} : { id: { in: visibleIds } })
      },
      select: { id: true, name: true, code: true },
      orderBy: { name: "asc" }
    })
  ]);
  const access =
    principal.actor.role === "ADMIN" || principal.actor.role === "EXECUTIVE"
      ? null
      : await prisma.divisionAccess.findMany({
          where: { userId: principal.actor.id, division: { orgId: principal.orgId } },
          select: { divisionId: true, level: true }
        });
  return {
    actor: { id: principal.actor.id, name: principal.actor.name, role: principal.actor.role },
    organisationId: principal.orgId,
    client: principal.client,
    scopes: principal.scopes,
    aiWriteAuthorized: Boolean(authorization?.scopes.includes(AI_SCOPE_WRITE)),
    divisions: divisions.map((division) => ({
      ...division,
      access: access === null ? "ORG_WIDE" : access.find((row) => row.divisionId === division.id)?.level ?? "NONE"
    }))
  };
}
