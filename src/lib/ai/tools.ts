import { ApiError, NotFoundError } from "../errors";
import type { Prisma } from "@prisma/client";
import { recordAudit, withAuditContext } from "../audit";
import { withTransaction } from "../transaction";
import { hasCapability } from "../permissions";
import { AiAuthError, assertAiWrite, principalSummary, type AiPrincipal } from "./auth";
import { AI_SCOPE_WRITE, sourceLabel } from "./config";
import { entity } from "./entities";
import * as ai from "../services/ai";
import * as imports from "../services/imports";

export type ToolContext = {
  principal: AiPrincipal;
  requestId: string;
};

export type ToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler: (context: ToolContext, args: Record<string, unknown>) => Promise<unknown>;
};

const objectSchema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false
});

function requireObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiError(400, `${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

const FORBIDDEN_IDENTITY_KEYS = new Set([
  "actorId",
  "actor_id",
  "userId",
  "user_id",
  "orgId",
  "org_id",
  "humanId",
  "principalId",
  "aiClient",
  "source"
]);

/** Identity always comes from the access token. A supplied actor ID is rejected. */
function rejectSuppliedIdentity(args: Record<string, unknown>): void {
  for (const key of Object.keys(args)) {
    if (FORBIDDEN_IDENTITY_KEYS.has(key)) {
      throw new ApiError(400, `"${key}" is not accepted. The authenticated human is taken from the access token.`);
    }
  }
}

function writeCapabilityFor(name: string) {
  const definition = entity(name);
  if (!definition.writeCapability || !definition.create) {
    throw new ApiError(400, `"${name}" cannot be written through AI.`);
  }
  return definition;
}

function assertEntityWrite(principal: AiPrincipal, definition: ReturnType<typeof entity>) {
  if (!definition.writeCapability || !hasCapability(principal.actor, definition.writeCapability)) {
    throw new ApiError(403, "Your existing role does not permit this operation.");
  }
}

export const TOOLS: ToolDefinition[] = [
  {
    name: "rhema_whoami",
    description:
      "Return the authenticated human, organisation, AI client, scopes and whether AI writes are explicitly authorized.",
    inputSchema: objectSchema({}),
    handler: async ({ principal }) => principalSummary(principal)
  },
  {
    name: "rhema_list_records",
    description:
      "Search records the authenticated human is allowed to read. Existing role, organisation and division permissions are applied.",
    inputSchema: objectSchema(
      {
        entity: { type: "string", description: "Entity name, for example animal, ingredient, order." },
        filters: { type: "object", description: "Optional filters such as divisionId, status or search." },
        limit: { type: "integer", minimum: 1, maximum: 500 }
      },
      ["entity"]
    ),
    handler: async ({ principal }, args) => {
      const name = String(args.entity ?? "");
      const definition = entity(name);
      if (!hasCapability(principal.actor, definition.readCapability)) {
        throw new ApiError(403, "Your existing role does not permit reading this entity.");
      }
      const filters = args.filters ? requireObject(args.filters, "filters") : {};
      if (args.limit !== undefined) filters.limit = args.limit;
      return definition.list(principal.actor, filters);
    }
  },
  {
    name: "rhema_get_record",
    description: "Retrieve one record by id, subject to the authenticated human's existing permissions.",
    inputSchema: objectSchema(
      {
        entity: { type: "string" },
        id: { type: "string" }
      },
      ["entity", "id"]
    ),
    handler: async ({ principal }, args) => {
      const definition = entity(String(args.entity ?? ""));
      if (!hasCapability(principal.actor, definition.readCapability)) {
        throw new ApiError(403, "Your existing role does not permit reading this entity.");
      }
      if (!definition.get) throw new ApiError(400, "This entity does not support retrieval by id.");
      return definition.get(principal.actor, String(args.id ?? ""));
    }
  },
  {
    name: "rhema_validate_change",
    description:
      "Validate a proposed create or update without saving it. Uses the same business rules as the application.",
    inputSchema: objectSchema(
      {
        entity: { type: "string" },
        action: { type: "string", enum: ["create", "update"] },
        id: { type: "string" },
        values: { type: "object" }
      },
      ["entity", "action", "values"]
    ),
    handler: async ({ principal }, args) => {
      const definition = writeCapabilityFor(String(args.entity ?? ""));
      const action = String(args.action);
      const values = requireObject(args.values, "values");
      if (action === "update") {
        if (!args.id) throw new ApiError(400, "id is required to validate an update.");
        if (!definition.update) throw new ApiError(400, "This entity does not support updates through AI.");
        const before = definition.get ? await definition.get(principal.actor, String(args.id)) : null;
        try {
          const after = await ai.dryRun(() => definition.update!(principal.actor, String(args.id), values));
          return { valid: true, entity: definition.name, action, before, after };
        } catch (error) {
          return {
            valid: false,
            entity: definition.name,
            action,
            before,
            error: error instanceof ApiError ? error.message : "The proposed change failed validation."
          };
        }
      }
      if (action !== "create") throw new ApiError(400, "action must be create or update.");
      try {
        const after = await ai.dryRun(() => definition.create!(principal.actor, values));
        return { valid: true, entity: definition.name, action, before: null, after };
      } catch (error) {
        return {
          valid: false,
          entity: definition.name,
          action,
          error: error instanceof ApiError ? error.message : "The proposed change failed validation."
        };
      }
    }
  },
  {
    name: "rhema_create_record",
    description:
      "Create one approved record as the authenticated human. Requires an active explicit ai:data:write authorization and the existing application capability.",
    inputSchema: objectSchema(
      {
        entity: { type: "string" },
        values: { type: "object" }
      },
      ["entity", "values"]
    ),
    handler: async (context, args) => {
      await assertAiWrite(context.principal);
      const definition = writeCapabilityFor(String(args.entity ?? ""));
      assertEntityWrite(context.principal, definition);
      if (definition.consequential) {
        throw new ApiError(409, "This entity requires prepare_bulk_operation and a human confirmation.");
      }
      const values = requireObject(args.values, "values");
      return singleWrite(context, definition.name, "create", null, values);
    }
  },
  {
    name: "rhema_update_record",
    description:
      "Update one approved record as the authenticated human. Requires ai:data:write plus the existing application capability and division access.",
    inputSchema: objectSchema(
      {
        entity: { type: "string" },
        id: { type: "string" },
        values: { type: "object" }
      },
      ["entity", "id", "values"]
    ),
    handler: async (context, args) => {
      await assertAiWrite(context.principal);
      const definition = writeCapabilityFor(String(args.entity ?? ""));
      assertEntityWrite(context.principal, definition);
      if (!definition.update) throw new ApiError(400, "This entity does not support updates through AI.");
      if (definition.consequential) {
        throw new ApiError(409, "This entity requires prepare_bulk_operation and a human confirmation.");
      }
      const values = requireObject(args.values, "values");
      return singleWrite(context, definition.name, "update", String(args.id ?? ""), values);
    }
  },
  {
    name: "rhema_prepare_bulk_operation",
    description:
      "Validate a batch of creates and updates and create a pending operation. Nothing is committed until the authenticated human approves the review URL and the AI calls confirm.",
    inputSchema: objectSchema(
      {
        operations: {
          type: "array",
          minItems: 1,
          maxItems: 500,
          items: objectSchema(
            {
              entity: { type: "string" },
              action: { type: "string", enum: ["create", "update"] },
              id: { type: "string" },
              values: { type: "object" }
            },
            ["entity", "action", "values"]
          )
        },
        summary: { type: "string" },
        idempotencyKey: { type: "string" }
      },
      ["operations"]
    ),
    handler: async ({ principal, requestId }, args) => {
      await assertAiWrite(principal);
      return ai.prepareBulkOperation(principal.actor, {
        operations: args.operations,
        summary: typeof args.summary === "string" ? args.summary : undefined,
        idempotencyKey: typeof args.idempotencyKey === "string" ? args.idempotencyKey : undefined,
        orgId: principal.orgId,
        clientId: principal.client.id,
        clientName: principal.client.name,
        clientTrusted: principal.client.trusted,
        grantId: principal.grantId,
        requestId
      });
    }
  },
  {
    name: "rhema_get_pending_operation",
    description: "Retrieve a prepared operation, its preview, counts, hash and human confirmation state.",
    inputSchema: objectSchema({ pendingOperationId: { type: "string" } }, ["pendingOperationId"]),
    handler: async ({ principal }, args) =>
      ai.getPendingOperation(principal.actor, String(args.pendingOperationId ?? ""))
  },
  {
    name: "rhema_confirm_pending_operation",
    description:
      "Commit a prepared operation. The server requires a valid, unexpired, one-time human confirmation made through the Rhema review page.",
    inputSchema: objectSchema(
      {
        pendingOperationId: { type: "string" },
        previewHash: { type: "string" },
        idempotencyKey: { type: "string" }
      },
      ["pendingOperationId"]
    ),
    handler: async (context, args) => {
      await assertAiWrite(context.principal);
      return ai.commitPendingOperation(String(args.pendingOperationId ?? ""), {
        actor: context.principal.actor,
        orgId: context.principal.orgId,
        clientId: context.principal.client.id,
        grantId: context.principal.grantId,
        requestId: context.requestId,
        source: sourceLabel(context.principal.client.id),
        clientName: context.principal.client.name,
        clientTrusted: context.principal.client.trusted,
        previewHash: typeof args.previewHash === "string" ? args.previewHash : undefined
      });
    }
  },
  {
    name: "rhema_cancel_pending_operation",
    description: "Cancel a prepared operation before it is committed.",
    inputSchema: objectSchema({ pendingOperationId: { type: "string" } }, ["pendingOperationId"]),
    handler: async ({ principal }, args) => {
      await assertAiWrite(principal);
      return ai.cancelPendingOperation(principal.actor, String(args.pendingOperationId ?? ""));
    }
  },
  {
    name: "rhema_get_operation_status",
    description: "Return the status, result and audit evidence for an operation prepared by this human.",
    inputSchema: objectSchema({ pendingOperationId: { type: "string" } }, ["pendingOperationId"]),
    handler: async ({ principal }, args) => ai.operationStatus(principal.actor, String(args.pendingOperationId ?? ""))
  },
  {
    name: "rhema_get_audit_evidence",
    description: "Read audit events for a record or request. Requires the existing audit:read capability.",
    inputSchema: objectSchema({
      entityType: { type: "string" },
      entityId: { type: "string" },
      requestId: { type: "string" },
      source: { type: "string" },
      limit: { type: "integer", minimum: 1, maximum: 500 }
    }),
    handler: async ({ principal }, args) => {
      const definition = entity("audit_event");
      if (!hasCapability(principal.actor, definition.readCapability)) {
        throw new ApiError(403, "Your existing role does not permit reading audit evidence.");
      }
      return definition.list(principal.actor, args);
    }
  },
  {
    name: "rhema_inspect_import",
    description:
      "Inspect a workbook uploaded through the authenticated Rhema import endpoint: sheets, headings, row counts and samples.",
    inputSchema: objectSchema({ batchId: { type: "string" } }, ["batchId"]),
    handler: async ({ principal }, args) => imports.inspectImportBatch(principal.actor, String(args.batchId ?? ""))
  },
  {
    name: "rhema_prepare_import",
    description:
      "Map workbook columns, validate every row and prepare a pending import. Nothing is written until the human confirms and the AI commits.",
    inputSchema: objectSchema(
      {
        batchId: { type: "string" },
        sheetName: { type: "string" },
        mapping: { type: "object", additionalProperties: { type: "string" } },
        mode: { type: "string", enum: ["create_only", "upsert"] },
        idempotencyKey: { type: "string" }
      },
      ["batchId", "sheetName", "mapping"]
    ),
    handler: async (context, args) => {
      await assertAiWrite(context.principal);
      return imports.prepareImportBatch(
        context.principal.actor,
        {
          batchId: args.batchId,
          sheetName: args.sheetName,
          mapping: args.mapping,
          mode: args.mode,
          idempotencyKey: args.idempotencyKey
        },
        {
          orgId: context.principal.orgId,
          clientId: context.principal.client.id,
          clientName: context.principal.client.name,
          clientTrusted: context.principal.client.trusted,
          grantId: context.principal.grantId,
          requestId: context.requestId,
          source: sourceLabel(context.principal.client.id)
        }
      );
    }
  },
  {
    name: "rhema_import_status",
    description: "Return import status, row outcomes, provenance and audit evidence.",
    inputSchema: objectSchema({ batchId: { type: "string" } }, ["batchId"]),
    handler: async ({ principal }, args) => imports.importStatus(principal.actor, String(args.batchId ?? ""))
  }
];

async function singleWrite(
  context: ToolContext,
  entityName: string,
  action: "create" | "update",
  id: string | null,
  values: Record<string, unknown>
) {
  const definition = writeCapabilityFor(entityName);
  const source = sourceLabel(context.principal.client.id);
  if (action === "update" && !id) throw new ApiError(400, "id is required.");

  return withTransaction(
    async () => {
      const before = action === "update" && definition.get ? await definition.get(context.principal.actor, id!) : null;
      const after = await withAuditContext(
        {
          source,
          requestId: context.requestId,
          orgId: context.principal.orgId,
          before,
          extra: {
            tokenId: context.principal.tokenId,
            aiClientId: context.principal.client.id,
            aiClientName: context.principal.client.name
          }
        },
        () =>
          action === "create"
            ? definition.create!(context.principal.actor, values)
            : definition.update!(context.principal.actor, id!, values)
      );
      const entityId =
        after && typeof after === "object" && "id" in after ? String((after as { id: unknown }).id) : id;
      await recordAudit({
        actorId: context.principal.actor.id,
        action: `ai.write.${action}`,
        entityType: definition.label,
        entityId,
        source,
        requestId: context.requestId,
        context: {
          orgId: context.principal.orgId,
          operation: action,
          entity: definition.name,
          aiClientId: context.principal.client.id,
          aiClientName: context.principal.client.name,
          tokenId: context.principal.tokenId,
          before,
          after
        } as Prisma.InputJsonValue
      });
      return { entity: definition.name, action, id: entityId, before, after };
    },
    { timeout: 30000 }
  );
}

export function toolByName(name: string): ToolDefinition | undefined {
  return TOOLS.find((tool) => tool.name === name);
}

export function toolDefinitions() {
  return TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: {
      readOnlyHint: !["rhema_create_record", "rhema_update_record", "rhema_prepare_bulk_operation", "rhema_confirm_pending_operation", "rhema_cancel_pending_operation", "rhema_prepare_import"].includes(
        tool.name
      ),
      destructiveHint: false,
      openWorldHint: false
    }
  }));
}

export async function callTool(name: string, args: unknown, context: ToolContext) {
  const tool = toolByName(name);
  if (!tool) throw new ApiError(404, `Unknown tool "${name}".`);
  const parsedArgs = args === undefined || args === null ? {} : requireObject(args, "arguments");
  rejectSuppliedIdentity(parsedArgs);
  return tool.handler(context, parsedArgs);
}

export function toolErrorPayload(error: unknown) {
  if (error instanceof AiAuthError) {
    return { code: error.code === "forbidden" ? "forbidden" : error.code, message: error.message };
  }
  if (error instanceof NotFoundError) {
    return { code: "not_found", message: error.message };
  }
  if (error instanceof ApiError) {
    const code =
      error.status === 401
        ? "unauthorized"
        : error.status === 403
          ? "forbidden"
          : error.status === 404
            ? "not_found"
            : error.status === 409
              ? "conflict"
              : error.status === 410
                ? "expired"
                : "invalid_request";
    return { code, message: error.message };
  }
  return { code: "internal_error", message: "The operation could not be completed." };
}

export { AI_SCOPE_WRITE };
