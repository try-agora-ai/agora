import {
  ChangeToolAudienceBody,
  ClassifyToolOperationsBody,
  CreateToolBody,
  fromPublicId,
  ReplaceToolTokenBody,
  type ToolListResponse,
  ToolParam,
  type ToolResponse,
  toPublicId,
} from "@agora/contracts";
import {
  type CreateToolError,
  changeToolAudience,
  classifyToolOperations,
  createTool,
  type Deps,
  getTool,
  listTools,
  replaceToolToken,
  retireTool,
  type ToolView,
} from "@agora/domain";
import type { Context } from "hono";
import { factory } from "../http/factory.ts";
import { requireSession, requireWorkspace } from "../http/middlewares/session.ts";
import { problem } from "../http/problem.ts";
import { validate } from "../http/validate.ts";

const assertNever = (value: never): never => {
  throw new Error(`Unhandled error code: ${JSON.stringify(value)}`);
};

type ToolError =
  | CreateToolError
  | { code: "tool_not_found" }
  | { code: "tool_operation_not_found" }
  | { code: "provider_unavailable" };

const toToolDto = (tool: ToolView): ToolResponse => ({
  id: toPublicId("tool", tool.id),
  name: tool.name,
  serverUrl: tool.serverUrl,
  audience:
    tool.audience === null
      ? null
      : { collectionId: toPublicId("collection", tool.audience.collectionId), name: tool.audience.name },
  account: { name: tool.accountName },
  connectedBy: { id: toPublicId("user", tool.connectedBy.id), name: tool.connectedBy.name },
  connectedAt: tool.connectedAt.toISOString(),
  needsReconnecting: tool.needsReconnecting,
  needsReconnectingSince: tool.needsReconnectingSince?.toISOString() ?? null,
  operations: tool.operations.map((operation) => ({
    name: operation.name,
    description: operation.description,
    inputSchema: operation.inputSchema,
    access: operation.access,
    readOnlyHint: operation.readOnlyHint,
  })),
});

/** The bare id of the Tool of the route; the schema already checked its prefix. */
const toolIdOf = (param: { toolId: string }) => fromPublicId("tool", param.toolId) ?? "";

/** The bare id of the audience's Collection, `null` for the whole workspace; the schema already checked the prefix. */
const audienceOf = (audience: { collectionId: string } | null) =>
  audience === null ? null : (fromPublicId("collection", audience.collectionId) ?? "");

function toolProblem(c: Context, error: ToolError) {
  switch (error.code) {
    // Only an Owner manages the Tools, and anyone else is answered as for a Tool that does not exist (#382).
    case "forbidden":
    case "tool_not_found":
      return problem(c, { status: 404, code: "not_found", title: "Not found" });
    case "audience_not_found":
      return problem(c, {
        status: 422,
        code: "validation_failed",
        title: "The audience is not a Collection of the workspace",
        detail: "audience.collectionId: Choose a Collection of the workspace, or the whole workspace.",
      });
    case "tool_server_refused":
      return problem(c, {
        status: 422,
        code: "tool_server_refused",
        title: "This address cannot be used for a Tool",
        detail: "serverUrl: Use the https address of a public MCP server.",
      });
    case "tool_token_refused":
      return problem(c, {
        status: 422,
        code: "tool_token_refused",
        title: "The server refused the token",
        detail: "token: Paste an API key of the dedicated account.",
      });
    case "tool_server_unavailable":
      return problem(c, {
        status: 503,
        code: "tool_server_unavailable",
        title: "The server did not answer",
        detail: "Try again in a few minutes.",
      });
    case "provider_unavailable":
      return problem(c, {
        status: 503,
        code: "provider_unavailable",
        title: "The token could not be kept",
        detail: "Try again in a few minutes.",
      });
    case "tool_operation_not_found":
      return problem(c, {
        status: 422,
        code: "tool_operation_not_found",
        title: "The Tool has no such operation",
        detail: "operations: Classify the operations listed for the Tool.",
      });
    default:
      return assertNever(error);
  }
}

/**
 * The Tools an Owner binds to remote MCP servers with a shared account (#382, ADR-0063): create, list, read, change
 * the audience, classify the operations, give a new token ("Update list") and retire. The token comes in and goes to
 * the vault; no answer carries it.
 */
export const toolRoutes = (deps: Deps) =>
  factory
    .createApp()
    .use(requireSession(deps), requireWorkspace)
    .post("/", validate("json", CreateToolBody), async (c) => {
      const body = c.req.valid("json");
      const result = await createTool(deps, c.get("auth"), {
        name: body.name,
        serverUrl: body.serverUrl,
        token: body.token,
        accountName: body.accountName,
        audienceCollectionId: audienceOf(body.audience),
      });
      if (!result.ok) return toolProblem(c, result.error);
      return c.json(toToolDto(result.value), 201);
    })
    .get("/", async (c) => {
      const result = await listTools(deps, c.get("auth"));
      if (!result.ok) return toolProblem(c, result.error);
      const body: ToolListResponse = { tools: result.value.map(toToolDto) };
      return c.json(body, 200);
    })
    .get("/:toolId", validate("param", ToolParam), async (c) => {
      const result = await getTool(deps, c.get("auth"), { toolId: toolIdOf(c.req.valid("param")) });
      if (!result.ok) return toolProblem(c, result.error);
      return c.json(toToolDto(result.value), 200);
    })
    .put("/:toolId/audience", validate("param", ToolParam), validate("json", ChangeToolAudienceBody), async (c) => {
      const result = await changeToolAudience(deps, c.get("auth"), {
        toolId: toolIdOf(c.req.valid("param")),
        audienceCollectionId: audienceOf(c.req.valid("json").audience),
      });
      if (!result.ok) return toolProblem(c, result.error);
      return c.json(toToolDto(result.value), 200);
    })
    .put(
      "/:toolId/operations",
      validate("param", ToolParam),
      validate("json", ClassifyToolOperationsBody),
      async (c) => {
        const result = await classifyToolOperations(deps, c.get("auth"), {
          toolId: toolIdOf(c.req.valid("param")),
          operations: c.req.valid("json").operations,
        });
        if (!result.ok) return toolProblem(c, result.error);
        return c.json(toToolDto(result.value), 200);
      },
    )
    // "Update list": the operations are read again with the token sent, which then replaces the one kept.
    .post("/:toolId/token", validate("param", ToolParam), validate("json", ReplaceToolTokenBody), async (c) => {
      const body = c.req.valid("json");
      const result = await replaceToolToken(deps, c.get("auth"), {
        toolId: toolIdOf(c.req.valid("param")),
        token: body.token,
        accountName: body.accountName,
      });
      if (!result.ok) return toolProblem(c, result.error);
      return c.json(toToolDto(result.value), 200);
    })
    .delete("/:toolId", validate("param", ToolParam), async (c) => {
      const result = await retireTool(deps, c.get("auth"), { toolId: toolIdOf(c.req.valid("param")) });
      if (!result.ok) return toolProblem(c, result.error);
      return c.body(null, 204);
    });
