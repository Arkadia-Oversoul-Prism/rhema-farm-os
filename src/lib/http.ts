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

export async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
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
