import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type AccessTokenClaims = {
  iss: string;
  aud: string | string[];
  sub: string;
  org: string;
  scope: string;
  client_id: string;
  gid: string;
  jti: string;
  iat: number;
  exp: number;
  typ: "ai_access";
};

export class TokenError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "TokenError";
    this.code = code;
  }
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function safeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function pkceChallenge(verifier: string): string {
  return base64url(createHash("sha256").update(verifier).digest());
}

export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  return safeEqual(pkceChallenge(verifier), challenge);
}

export function signAccessToken(
  claims: Omit<AccessTokenClaims, "iat" | "exp" | "typ">,
  secret: string,
  ttlSeconds: number,
  now = Date.now()
): { token: string; claims: AccessTokenClaims } {
  const iat = Math.floor(now / 1000);
  const payload: AccessTokenClaims = { ...claims, iat, exp: iat + ttlSeconds, typ: "ai_access" };
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64url(JSON.stringify(payload));
  const signature = createHmac("sha256", secret).update(`${header}.${body}`).digest("base64url");
  return { token: `${header}.${body}.${signature}`, claims: payload };
}

export function verifyAccessToken(
  token: string,
  options: { issuer: string; audience: string; secret: string; now?: number }
): AccessTokenClaims {
  const parts = token.split(".");
  if (parts.length !== 3) throw new TokenError("invalid_token", "The access token is malformed.");
  const [header, body, signature] = parts;

  let parsedHeader: { alg?: string; typ?: string };
  try {
    parsedHeader = JSON.parse(Buffer.from(header, "base64url").toString("utf8"));
  } catch {
    throw new TokenError("invalid_token", "The access token header is invalid.");
  }
  if (parsedHeader.alg !== "HS256" || parsedHeader.typ !== "JWT") {
    throw new TokenError("invalid_token", "Unsupported access token algorithm.");
  }

  const expected = createHmac("sha256", options.secret).update(`${header}.${body}`).digest("base64url");
  if (!safeEqual(signature, expected)) {
    throw new TokenError("invalid_token", "The access token signature is invalid.");
  }

  let claims: AccessTokenClaims;
  try {
    claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    throw new TokenError("invalid_token", "The access token payload is invalid.");
  }

  const now = Math.floor((options.now ?? Date.now()) / 1000);
  if (claims.typ !== "ai_access") throw new TokenError("invalid_token", "The token type is not accepted.");
  if (claims.iss !== options.issuer) throw new TokenError("invalid_token", "The token issuer is not accepted.");
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(options.audience)) throw new TokenError("invalid_token", "The token audience is not accepted.");
  if (!Number.isFinite(claims.exp) || claims.exp <= now) throw new TokenError("invalid_token", "The access token has expired.");
  if (!Number.isFinite(claims.iat) || claims.iat > now + 60) throw new TokenError("invalid_token", "The access token is not yet valid.");
  if (!claims.sub || !claims.gid || !claims.client_id || !claims.jti) {
    throw new TokenError("invalid_token", "The access token is missing required claims.");
  }
  return claims;
}

function canonical(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return value.toString();
  if (value && typeof value === "object" && typeof (value as { toJSON?: unknown }).toJSON === "function") {
    return canonical((value as { toJSON: () => unknown }).toJSON());
  }
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .filter((key) => record[key] !== undefined)
        .map((key) => [key, canonical(record[key])])
    );
  }
  return value;
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(canonical(value));
}

export function previewHash(value: unknown): string {
  return sha256(stableStringify(value));
}
