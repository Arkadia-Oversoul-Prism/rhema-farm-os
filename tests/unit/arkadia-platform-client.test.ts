import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ArkadiaPlatformClient, createArkadiaClient } from "../../src/lib/integration/arkadia/client";

/**
 * The client is exercised twice: against a real HTTP server (it must actually
 * speak HTTP, not merely satisfy a fake) and against a fake fetcher for the
 * shapes a server would need a proxy to produce (oversized body, invalid JSON,
 * timeout, redirect, version mismatch).
 */

const PLATFORM = "/api/platform/v1";
const PRODUCT = "rhema-farm-os";

let server: Server;
let baseUrl = "";
const seen: { method: string; path: string; authorization: string | null; version: string | null; requestId: string | null }[] =
  [];

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

before(async () => {
  server = createServer((req, res) => {
    const path = req.url ?? "";
    seen.push({
      method: req.method ?? "",
      path,
      authorization: (req.headers.authorization as string) ?? null,
      version: (req.headers["x-arkadia-contract-version"] as string) ?? null,
      requestId: (req.headers["x-request-id"] as string) ?? null
    });
    if (path === `${PLATFORM}/me`) {
      json(
        res,
        200,
        {
          subject: { subject_ref: "firebase:abc", provider: "firebase", email: "ops@rhema.example", email_verified: true },
          contract_version: "1"
        },
        { "x-request-id": "req-echo" }
      );
      return;
    }
    if (path === `${PLATFORM}/me/workspaces`) {
      json(res, 200, {
        items: [
          {
            id: "ws-personal",
            workspace_type: "PERSONAL",
            display_name: "Personal",
            lifecycle: "ACTIVE",
            membership: { role: "OWNER", status: "ACTIVE" }
          },
          {
            id: "ws-org",
            workspace_type: "ORGANISATION",
            display_name: "Rhema Farms",
            lifecycle: "ACTIVE",
            membership: { role: "ADMIN", status: "ACTIVE" }
          }
        ],
        contract_version: "1"
      });
      return;
    }
    if (path === `${PLATFORM}/organisation-workspaces/ws-org/product-installations/${PRODUCT}`) {
      json(res, 200, {
        installation: { id: "inst-1", workspace_id: "ws-org", product_id: PRODUCT, state: "ENABLED" },
        contract_version: "1"
      });
      return;
    }
    if (path === `${PLATFORM}/organisation-workspaces/ws-none/product-installations/${PRODUCT}`) {
      // A 404 here is an answer ("not installed"), not an outage. The body is the
      // CONTRACT-02 §6 envelope the platform actually serves.
      json(res, 404, { error: { code: "NOT_FOUND", message: "Resource not found.", request_id: "REQ-srv" } });
      return;
    }
    if (path === `${PLATFORM}/organisation-workspaces/ws-denied/product-installations/${PRODUCT}`) {
      json(res, 403, { error: { code: "workspace_forbidden", message: "Denied.", request_id: "REQ-srv" } });
      return;
    }
    json(res, 500, { error: { code: "INTERNAL_ERROR", message: "Unexpected.", request_id: "REQ-srv" } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("platform client over real HTTP", () => {
  test("reads verified identity and never leaks the bearer token", async () => {
    const client = createArkadiaClient({ baseUrl: `${baseUrl}/`, requestId: () => "req-test" });
    const result = await client.getIdentity("secret-token-value");
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data.subject_ref, "firebase:abc");
    assert.equal(result.data.email, "ops@rhema.example");
    assert.equal(result.data.email_verified, true);
    assert.equal(result.request_id, "req-echo");
    assert.ok(!JSON.stringify(result).includes("secret-token-value"), "the token must not appear in a result");
  });

  test("every request is a GET carrying the contract version and a request id", async () => {
    seen.length = 0;
    const client = createArkadiaClient({ baseUrl, requestId: () => "req-2" });
    await client.getIdentity("t");
    await client.listWorkspaces("t");
    await client.getInstallation("t", "ws-org", PRODUCT);
    assert.equal(seen.length, 3);
    for (const request of seen) {
      assert.equal(request.method, "GET");
      assert.equal(request.version, "1");
      assert.equal(request.requestId, "req-2");
      assert.equal(request.authorization, "Bearer t");
      assert.ok(request.path.startsWith(PLATFORM), request.path);
    }
  });

  test("a 404 on installation is an answer, not an outage", async () => {
    const client = createArkadiaClient({ baseUrl });
    const result = await client.getInstallation("t", "ws-none", PRODUCT);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(result.data, null);
  });

  test("a served CONTRACT-02 section 6 failure keeps its machine code", async () => {
    const client = createArkadiaClient({ baseUrl });
    const result = await client.getInstallation("t", "ws-denied", PRODUCT);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.status, 403);
    assert.equal(result.platform_code, "workspace_forbidden");
  });

  test("workspace listing distinguishes personal from organisational", async () => {
    const client = createArkadiaClient({ baseUrl });
    const result = await client.listWorkspaces("t");
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(
      result.data.map((entry) => [entry.workspace_id, entry.workspace_type]),
      [
        ["ws-personal", "PERSONAL"],
        ["ws-org", "ORGANISATION"]
      ]
    );
  });
});

function fakeFetcher(response: () => Promise<Response> | Response): typeof fetch {
  return (async () => response()) as unknown as typeof fetch;
}

describe("platform client failure matrix (no response shape is a success by accident)", () => {
  const client = (fetcher: typeof fetch) =>
    createArkadiaClient({ baseUrl: "https://platform.example", fetcher, timeoutMs: 25 });

  test("an unconfigured origin fails closed without a request", async () => {
    let called = false;
    const instance = createArkadiaClient({
      baseUrl: "   ",
      fetcher: (async () => {
        called = true;
        return new Response("{}");
      }) as unknown as typeof fetch
    });
    assert.equal(instance.configured, false);
    const result = await instance.getIdentity("t");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PLATFORM_NOT_CONFIGURED");
    assert.equal(called, false);
  });

  test("an incompatible contract version is a hard failure", async () => {
    const result = await client(
      fakeFetcher(() => new Response(JSON.stringify({ subject: {}, contract_version: "2" }), { status: 200 }))
    ).getIdentity("t");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PLATFORM_INCOMPATIBLE_VERSION");
  });

  test("a missing contract version is a malformed response", async () => {
    const result = await client(
      fakeFetcher(() => new Response(JSON.stringify({ subject: { subject_ref: "x" } }), { status: 200 }))
    ).getIdentity("t");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PLATFORM_MALFORMED_RESPONSE");
  });

  test("invalid JSON is a malformed response, not an empty success", async () => {
    const result = await client(fakeFetcher(() => new Response("<html>", { status: 200 }))).getIdentity("t");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PLATFORM_MALFORMED_RESPONSE");
  });

  test("an oversized body is refused before it is parsed", async () => {
    const body = JSON.stringify({ contract_version: "1", subject: { subject_ref: "x".repeat(300_000) } });
    const result = await client(fakeFetcher(() => new Response(body, { status: 200 }))).getIdentity("t");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PLATFORM_MALFORMED_RESPONSE");
  });

  test("status codes map to distinguishable failures and preserve the platform code", async () => {
    const cases: [number, string][] = [
      [401, "PLATFORM_UNAUTHORIZED"],
      [403, "PLATFORM_FORBIDDEN"],
      [409, "PLATFORM_CONFLICT"],
      [422, "PLATFORM_INVALID"],
      [429, "PLATFORM_RATE_LIMITED"],
      [503, "PLATFORM_UNAVAILABLE"],
      [400, "PLATFORM_REJECTED"]
    ];
    for (const [status, code] of cases) {
      const body = { error: { code: "platform_code_x", message: "m", request_id: "REQ-x" } };
      const result = await client(fakeFetcher(() => new Response(JSON.stringify(body), { status }))).getIdentity("t");
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.code, code);
      assert.equal(result.status, status);
      assert.equal(result.platform_code, "platform_code_x");
    }
  });

  test("reads the machine code at the CONTRACT-02 section 6 path", async () => {
    const body = {
      error: { code: "workspace_suspended", message: "Workspace is suspended.", request_id: "REQ-abc" }
    };
    const result = await client(fakeFetcher(() => new Response(JSON.stringify(body), { status: 409 }))).getIdentity(
      "t"
    );
    assert.equal(result.ok, false);
    if (result.ok) return;
    // The status still classifies the failure; the contract path supplies the code.
    assert.equal(result.code, "PLATFORM_CONFLICT");
    assert.equal(result.platform_code, "workspace_suspended");
  });

  test("the contract path wins over a legacy detail body", async () => {
    const body = {
      error: { code: "envelope_code", message: "m", request_id: "REQ-x" },
      detail: { code: "legacy_code" }
    };
    const result = await client(fakeFetcher(() => new Response(JSON.stringify(body), { status: 403 }))).getIdentity(
      "t"
    );
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.platform_code, "envelope_code");
  });

  test("still reads a pre-envelope deployment's detail body", async () => {
    const body = { detail: { code: "legacy_code" } };
    const result = await client(fakeFetcher(() => new Response(JSON.stringify(body), { status: 403 }))).getIdentity(
      "t"
    );
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.platform_code, "legacy_code");
  });

  test("an aborted request is a timeout and a transport error is unreachable", async () => {
    const hangingFetcher = ((_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    const timeout = await client(hangingFetcher).getIdentity("t");
    assert.equal(timeout.ok, false);
    if (!timeout.ok) assert.equal(timeout.code, "PLATFORM_TIMEOUT");

    const unreachable = await client(
      fakeFetcher(() => {
        throw new Error("ECONNREFUSED");
      })
    ).getIdentity("t");
    assert.equal(unreachable.ok, false);
    if (!unreachable.ok) assert.equal(unreachable.code, "PLATFORM_UNREACHABLE");
  });

  test("a subject without a canonical reference is malformed", async () => {
    const result = await client(
      fakeFetcher(() => new Response(JSON.stringify({ contract_version: "1", subject: {} }), { status: 200 }))
    ).getIdentity("t");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, "PLATFORM_MALFORMED_RESPONSE");
  });

  test("normaliseBaseUrl removes trailing separators only", async () => {
    const { normaliseBaseUrl } = await import("../../src/lib/integration/arkadia/client");
    assert.equal(normaliseBaseUrl(" https://x.example/// "), "https://x.example");
    assert.equal(normaliseBaseUrl("https://x.example/api"), "https://x.example/api");
  });

  test("the client exposes no mutating method", () => {
    const methods = Object.getOwnPropertyNames(ArkadiaPlatformClient.prototype);
    const reads = methods.filter((name) => /^(get|list|read)/.test(name));
    const rest = methods.filter((name) => !/^(get|list|read)/.test(name) && name !== "constructor");
    // Every public method either reads (`get*`/`list*`) or is the constructor.
    assert.deepEqual(rest, ["configured"]);
    assert.deepEqual(reads.sort(), ["getIdentity", "getInstallation", "getJson", "listWorkspaces"]);
  });
});

describe("the CONTRACT-02 section 6 paths are declared, not restated", () => {
  test("the contract module declares the envelope and correlation paths", async () => {
    const contract = await import("../../src/lib/integration/arkadia/contract");
    assert.deepEqual([...contract.ARKADIA_ERROR_ENVELOPE_PATH], ["error", "code"]);
    assert.deepEqual([...contract.ARKADIA_ERROR_REQUEST_ID_PATH], ["error", "request_id"]);
  });

  test("the reader walks the path it is given rather than a hard-coded shape", async () => {
    const { readDeclaredPath } = await import("../../src/lib/integration/arkadia/client");
    const body = { error: { code: "envelope_code", request_id: "REQ-1" }, detail: { code: "legacy_code" } };
    assert.equal(readDeclaredPath(body, ["error", "code"]), "envelope_code");
    assert.equal(readDeclaredPath(body, ["detail", "code"]), "legacy_code");
    assert.equal(readDeclaredPath(body, ["error", "request_id"]), "REQ-1");
    // A path that resolves to a container or to nothing is a miss, not a code.
    assert.equal(readDeclaredPath(body, ["error"]), null);
    assert.equal(readDeclaredPath(body, ["error", "missing"]), null);
    assert.equal(readDeclaredPath(null, ["error", "code"]), null);
    assert.equal(readDeclaredPath({ error: { code: "" } }, ["error", "code"]), null);
  });

  test("a failure without a correlation header still carries the envelope's request id", async () => {
    const body = { error: { code: "workspace_suspended", message: "m", request_id: "REQ-body" } };
    const result = await createArkadiaClient({
      baseUrl: "https://platform.example",
      requestId: () => "REQ-sent",
      fetcher: fakeFetcher(() => new Response(JSON.stringify(body), { status: 409 }))
    }).getIdentity("t");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.platform_code, "workspace_suspended");
    assert.equal(result.request_id, "REQ-body");
  });

  test("a header correlation id wins over the body's", async () => {
    const body = { error: { code: "workspace_suspended", message: "m", request_id: "REQ-body" } };
    const result = await createArkadiaClient({
      baseUrl: "https://platform.example",
      requestId: () => "REQ-sent",
      fetcher: fakeFetcher(
        () => new Response(JSON.stringify(body), { status: 409, headers: { "x-request-id": "REQ-header" } })
      )
    }).getIdentity("t");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.request_id, "REQ-header");
  });
});
