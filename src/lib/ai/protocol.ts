import { ApiError } from "../errors";
import { readBodyWithLimit } from "../http";
import { AiAuthError, resolveAiPrincipal } from "./auth";
import { protectedResourceMetadataUrl } from "./config";
import { randomToken } from "./tokens";
import { callTool, toolDefinitions, toolErrorPayload } from "./tools";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const PROTOCOL_VERSION = "2025-06-18";

type JsonRpcId = string | number | null;

type JsonRpcRequest = {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
};

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...headers
    }
  });
}

function rpcResult(id: JsonRpcId, result: unknown): Response {
  return json({ jsonrpc: "2.0", id, result }, 200, { "mcp-protocol-version": PROTOCOL_VERSION });
}

function rpcError(id: JsonRpcId, code: number, message: string, status = 200): Response {
  return json({ jsonrpc: "2.0", id, error: { code, message } }, status, {
    "mcp-protocol-version": PROTOCOL_VERSION
  });
}

function authChallenge(error: AiAuthError): Response {
  const parameters = [
    `resource_metadata="${protectedResourceMetadataUrl()}"`,
    error.code === "insufficient_scope" ? 'error="insufficient_scope"' : 'error="invalid_token"',
    `error_description="${error.message.replace(/"/g, "'")}"`
  ];
  return json(
    { error: "unauthorized", error_description: error.message },
    error.status,
    { "www-authenticate": `Bearer ${parameters.join(", ")}` }
  );
}

export async function handleMcp(request: Request): Promise<Response> {
  if (request.method !== "POST") {
    return json({ error: "Use POST for MCP JSON-RPC requests." }, 405, { allow: "POST" });
  }

  let principal;
  try {
    principal = await resolveAiPrincipal(request);
  } catch (error) {
    if (error instanceof AiAuthError) return authChallenge(error);
    throw error;
  }

  let text: string;
  try {
    text = (await readBodyWithLimit(request, MAX_BODY_BYTES)).toString("utf8");
  } catch (error) {
    if (error instanceof ApiError && error.status === 413) {
      return rpcError(null, -32600, "The request body is too large.", 413);
    }
    throw error;
  }
  let body: JsonRpcRequest;
  try {
    body = JSON.parse(text);
  } catch {
    return rpcError(null, -32700, "Parse error.");
  }
  if (Array.isArray(body)) {
    return rpcError(null, -32600, "Batch requests are not supported.");
  }
  if (!body || typeof body !== "object" || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return rpcError(body?.id ?? null, -32600, "Invalid JSON-RPC request.");
  }

  const id = body.id ?? null;
  const isNotification = body.id === undefined;
  const requestId = randomToken(12);

  if (body.method === "initialize") {
    return json(
      {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "rhema-farm-os", version: "1.0.0" },
          instructions:
            "Rhema Farm OS governed data access. The authenticated human is always the actor. Writes require an explicit ai:data:write authorization; bulk changes and imports require human confirmation through the review URL."
        }
      },
      200,
      {
        "mcp-protocol-version": PROTOCOL_VERSION,
        "mcp-session-id": randomToken(18)
      }
    );
  }

  if (body.method.startsWith("notifications/")) {
    return new Response(null, { status: 202 });
  }

  if (isNotification) {
    return new Response(null, { status: 202 });
  }

  if (body.method === "ping") return rpcResult(id, {});

  if (body.method === "tools/list") {
    return rpcResult(id, { tools: toolDefinitions() });
  }

  if (body.method === "tools/call") {
    const params = body.params ?? {};
    const name = params.name;
    if (typeof name !== "string") return rpcError(id, -32602, "tools/call requires a tool name.");
    try {
      const result = await callTool(name, params.arguments, { principal, requestId });
      const structured = result && typeof result === "object" && !Array.isArray(result) ? result : { result };
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(result) }],
        structuredContent: structured,
        isError: false
      });
    } catch (error) {
      const payload = toolErrorPayload(error);
      const status = error instanceof ApiError ? error.status : error instanceof AiAuthError ? error.status : 500;
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify({ error: payload }) }],
        isError: true,
        _meta: { status }
      });
    }
  }

  return rpcError(id, -32601, `Method "${body.method}" is not supported.`);
}
