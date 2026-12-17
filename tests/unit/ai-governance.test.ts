import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateAiWrite } from "../../src/lib/ai/auth";
import { pkceChallenge, signAccessToken, verifyAccessToken, verifyPkce, TokenError } from "../../src/lib/ai/tokens";

const READ = "ai:data:read";
const WRITE = "ai:data:write";
const SECRET = "unit-test-secret-that-is-long-enough-123456";

function decision(overrides: Partial<Parameters<typeof evaluateAiWrite>[0]> = {}) {
  return {
    role: "OPERATIONS_MANAGER" as const,
    tokenScopes: [READ, WRITE],
    grantScopes: [READ, WRITE],
    authorization: { scopes: [READ, WRITE], revokedAt: null, orgId: "org-1" },
    orgId: "org-1",
    ...overrides
  };
}

test("AI write requires the token scope, the connection scope and an explicit grant", () => {
  assert.equal(evaluateAiWrite(decision()).allowed, true);

  assert.equal(evaluateAiWrite(decision({ tokenScopes: [READ] })).allowed, false);
  assert.equal(evaluateAiWrite(decision({ grantScopes: [READ] })).allowed, false);
  assert.equal(evaluateAiWrite(decision({ authorization: null })).allowed, false);
  assert.equal(
    evaluateAiWrite(decision({ authorization: { scopes: [READ, WRITE], revokedAt: new Date(), orgId: "org-1" } })).allowed,
    false
  );
  assert.equal(
    evaluateAiWrite(decision({ authorization: { scopes: [READ], revokedAt: null, orgId: "org-1" } })).allowed,
    false
  );
});

test("the EXECUTIVE role can never write, even with every grant", () => {
  const result = evaluateAiWrite(decision({ role: "EXECUTIVE" }));
  assert.equal(result.allowed, false);
  assert.match(result.reason ?? "", /read-only/i);
});

test("an authorization from another organisation cannot authorize a write", () => {
  const result = evaluateAiWrite(
    decision({ authorization: { scopes: [READ, WRITE], revokedAt: null, orgId: "org-2" } })
  );
  assert.equal(result.allowed, false);
  assert.match(result.reason ?? "", /organisation/i);
});

test("access tokens are bound to issuer, audience, expiry and signature", () => {
  const { token } = signAccessToken(
    {
      iss: "https://rhema.test",
      aud: "https://rhema.test/api/mcp",
      sub: "user-1",
      org: "org-1",
      scope: READ,
      client_id: "client-1",
      gid: "grant-1",
      jti: "token-1"
    },
    SECRET,
    60
  );

  const claims = verifyAccessToken(token, {
    issuer: "https://rhema.test",
    audience: "https://rhema.test/api/mcp",
    secret: SECRET
  });
  assert.equal(claims.sub, "user-1");
  assert.equal(claims.org, "org-1");

  assert.throws(
    () => verifyAccessToken(token, { issuer: "https://other.test", audience: "https://rhema.test/api/mcp", secret: SECRET }),
    TokenError
  );
  assert.throws(
    () => verifyAccessToken(token, { issuer: "https://rhema.test", audience: "https://other.test/api/mcp", secret: SECRET }),
    TokenError
  );
  assert.throws(
    () => verifyAccessToken(token, { issuer: "https://rhema.test", audience: "https://rhema.test/api/mcp", secret: `${SECRET}x` }),
    TokenError
  );
  assert.throws(
    () =>
      verifyAccessToken(token, {
        issuer: "https://rhema.test",
        audience: "https://rhema.test/api/mcp",
        secret: SECRET,
        now: Date.now() + 120_000
      }),
    TokenError
  );
});

test("PKCE verifiers are checked with S256", () => {
  const verifier = "a".repeat(64);
  const challenge = pkceChallenge(verifier);
  assert.equal(verifyPkce(verifier, challenge), true);
  assert.equal(verifyPkce(`${verifier}b`, challenge), false);
  assert.equal(verifyPkce("short", challenge), false);
});
