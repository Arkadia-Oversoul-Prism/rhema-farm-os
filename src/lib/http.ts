import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { ApiError } from "./errors";

export function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status });
}

export function errorResponse(error: unknown): NextResponse {
  if (error instanceof ApiError) {
    return json({ error: error.message }, error.status);
  }
  if (error instanceof ZodError) {
    return json(
      {
        error: "Invalid input.",
        issues: error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }))
      },
      400
    );
  }
  console.error("Unhandled route error:", error);
  return json({ error: "The request could not be completed." }, 500);
}

type RouteContext = { params: Promise<Record<string, string>> };

/** Wraps a route handler so every failure becomes a safe JSON response. */
export function route(
  handler: (request: Request, context: RouteContext) => Promise<Response>
): (request: Request, context: RouteContext) => Promise<Response> {
  return async (request, context) => {
    try {
      return await handler(request, context);
    } catch (error) {
      return errorResponse(error);
    }
  };
}

const DEFAULT_JSON_BYTES = 1024 * 1024;

/**
 * Reads a request body without ever buffering more than maxBytes. The
 * Content-Length header is checked first, then the stream is capped so a
 * missing or dishonest header cannot bypass the limit.
 */
export async function readBodyWithLimit(request: Request, maxBytes: number): Promise<Buffer> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ApiError(413, `The request body exceeds the ${maxBytes}-byte limit.`);
  }
  if (!request.body) return Buffer.alloc(0);

  const reader = request.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ApiError(413, `The request body exceeds the ${maxBytes}-byte limit.`);
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

export async function readTextWithLimit(request: Request, maxBytes: number): Promise<string> {
  return (await readBodyWithLimit(request, maxBytes)).toString("utf8");
}

export async function readJson(request: Request, maxBytes = DEFAULT_JSON_BYTES): Promise<unknown> {
  const text = await readTextWithLimit(request, maxBytes);
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, "Expected a JSON request body.");
  }
}

export function parseDate(value: unknown, field: string): Date {
  if (typeof value !== "string" && !(value instanceof Date)) {
    throw new ApiError(400, `${field} must be an ISO date.`);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new ApiError(400, `${field} must be a valid ISO date.`);
  }
  return date;
}
