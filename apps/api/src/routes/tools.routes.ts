import {
  AgentToolAccessParam,
  AgentToolAccessQuery,
  type AgentToolAccessResponse,
  ChangeToolAudienceBody,
  ClassifyToolOperationsBody,
  ConnectionCallbackQuery,
  CreateToolBody,
  fromPublicId,
  ReplaceToolTokenBody,
  SetAgentToolAccessBody,
  type StartConnectionResponse,
  StartToolOAuthBody,
  type ToolCatalogResponse,
  type ToolListResponse,
  type ToolOAuthErrorCode,
  type ToolOperationChangesResponse,
  ToolParam,
  type ToolResponse,
  type ToolUsersResponse,
  toPublicId,
  type UnapprovedWritesResponse,
} from "@agora/contracts";
import {
  type AgentToolAccessView,
  type CompleteToolOAuthError,
  type CreateToolError,
  changeToolAudience,
  classifyToolOperations,
  completeToolReturn,
  createTool,
  type Deps,
  getTool,
  listToolAccessLevels,
  listToolCatalog,
  listToolOperationChanges,
  listTools,
  listToolUsers,
  listUnapprovedWrites,
  replaceToolToken,
  retireTool,
  setAgentToolAccess,
  startToolOAuth,
  startToolReconnection,
  type ToolView,
} from "@agora/domain";
import { recordOperationsClassified } from "@agora/telemetry";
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
  | { code: "provider_unavailable" }
  | { code: "tool_oauth_unavailable" }
  | { code: "tool_issuer_refused" }
  | { code: "tool_auth_method_mismatch" };

const toToolDto = (tool: ToolView): ToolResponse => ({
  id: toPublicId("tool", tool.id),
  name: tool.name,
  serverUrl: tool.serverUrl,
  audience:
    tool.audience === null
      ? null
      : { collectionId: toPublicId("collection", tool.audience.collectionId), name: tool.audience.name },
  prefix: tool.prefix,
  account: { name: tool.accountName },
  connectedBy: { id: toPublicId("user", tool.connectedBy.id), name: tool.connectedBy.name },
  connectedAt: tool.connectedAt.toISOString(),
  needsReconnecting: tool.needsReconnecting,
  needsReconnectingSince: tool.needsReconnectingSince?.toISOString() ?? null,
  authMethod: tool.authMethod,
  accountMode: tool.accountMode,
  connectedAccounts: tool.connectedAccounts,
  operations: tool.operations.map((operation) => ({
    name: operation.name,
    description: operation.description,
    inputSchema: operation.inputSchema,
    access: operation.access,
    readOnlyHint: operation.readOnlyHint,
    classifiedBy: operation.classifiedBy,
    problem: operation.problem,
  })),
});

/** The bare id of the Tool of the route; the schema already checked its prefix. */
const toolIdOf = (param: { toolId: string }) => fromPublicId("tool", param.toolId) ?? "";

/** #1407: an operation as a change of the Tool's list recorded it. */
const operationStateDto = (state: NonNullable<ToolOperationChangesResponse["changes"][number]["after"]>) => ({
  description: state.description,
  inputSchema: state.inputSchema,
  access: state.access,
});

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
    // #622: the catalog registered Agora with another authorization server than the one this server names, which
    // could be a server posing as the catalog's to be authorized with its client (#628).
    case "tool_issuer_refused":
      return problem(c, {
        status: 422,
        code: "tool_server_refused",
        title: "The server's sign-in is not the one Agora knows",
        detail:
          "This server signs in somewhere else than the catalog says. Check the address, or connect it with an API key.",
      });
    case "tool_oauth_unavailable":
      return problem(c, {
        status: 422,
        code: "tool_oauth_unavailable",
        title: "This server cannot be connected by OAuth",
        detail: "serverUrl: Connect it with an API key of a dedicated account.",
      });
    case "tool_auth_method_mismatch":
      return problem(c, {
        status: 409,
        code: "tool_auth_method_mismatch",
        title: "The Tool is connected another way",
        detail: "Reconnect a Tool connected by OAuth, and give a new API key to one connected by an API key.",
      });
    default:
      return assertNever(error);
  }
}

/** ADR-0168: the operations of a Tool just created, counted by where their class came from; the judge's on the worker. */
function countClassified(tool: ToolView): void {
  for (const source of ["annotation", "verb"] as const) {
    recordOperationsClassified(source, tool.operations.filter((each) => each.classifiedBy === source).length);
  }
}

/** ADR-0168: the agents' levels on the Tools, for an Owner. */
const toAccessDto = (items: AgentToolAccessView[]): AgentToolAccessResponse => ({
  items: items.map((each) => ({
    agent: { id: toPublicId("agent", each.agent.id), name: each.agent.name },
    tool: { id: toPublicId("tool", each.tool.id), name: each.tool.name },
    level: each.level,
  })),
});

/** #642: the code of why a Tool's OAuth return did not create or reconnect it, for the web's page of Tools. */
function oauthErrorCode(error: CompleteToolOAuthError): ToolOAuthErrorCode {
  return error.code;
}

const toolsPage = (deps: Deps, query: Record<string, string>) =>
  `${deps.webOrigin}/library/tools?${new URLSearchParams(query)}`;

/** #624: the web's page of the person's own accounts. */
const accountsPage = (deps: Deps, query: Record<string, string>) =>
  `${deps.webOrigin}/accounts?${new URLSearchParams(query)}`;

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
        ...(body.prefix === undefined ? {} : { prefix: body.prefix }),
      });
      if (!result.ok) return toolProblem(c, result.error);
      countClassified(result.value);
      return c.json(toToolDto(result.value), 201);
    })
    // #642 (ADR-0077): an Owner connects a Tool by the OAuth of its MCP server; the Tool is created at the return.
    .post("/oauth/start", validate("json", StartToolOAuthBody), async (c) => {
      const body = c.req.valid("json");
      const result = await startToolOAuth(deps, c.get("auth"), {
        name: body.name,
        serverUrl: body.serverUrl,
        audienceCollectionId: audienceOf(body.audience),
        ...(body.accountMode === undefined ? {} : { accountMode: body.accountMode }),
        ...(body.prefix === undefined ? {} : { prefix: body.prefix }),
      });
      if (!result.ok) return toolProblem(c, result.error);
      const answer: StartConnectionResponse = { authorizationUrl: result.value.authorizationUrl };
      return c.json(answer, 200);
    })
    // The authorization server sends the browser here: the answer is the web's page of Tools, with the Tool or the code
    // of why not. The state and the code stay out of the logs (the request's line has no query).
    .get("/oauth/callback", validate("query", ConnectionCallbackQuery), async (c) => {
      // #626: a person's own account also resumes the runs that wait for it.
      const { result, resumed } = await completeToolReturn(deps, c.get("auth"), c.req.valid("query"));
      const query: Record<string, string> = !result.ok
        ? { error: oauthErrorCode(result.error) }
        : { [result.value.reconnected ? "reconnected" : "connected"]: toPublicId("tool", result.value.toolId) };
      // #626 review (N1): the Room and the agent of a run that goes on, by id, for My accounts to point at.
      const [first] = resumed;
      if (first) {
        query.resumedRoom = toPublicId("room", first.roomId);
        query.resumedAgent = toPublicId("agent", first.agentId);
      }
      // #624: a person's own account comes back to their accounts, which a member can open; the Tools are the Owner's.
      const own = result.ok ? result.value.ownAccount : result.error.ownAccount;
      return c.redirect(own ? accountsPage(deps, query) : toolsPage(deps, query), 302);
    })
    .get("/", async (c) => {
      const result = await listTools(deps, c.get("auth"));
      if (!result.ok) return toolProblem(c, result.error);
      const body: ToolListResponse = { tools: result.value.map(toToolDto) };
      return c.json(body, 200);
    })
    // #623: the catalog "Add tool" opens with; a literal path, so before the Tool's.
    .get("/catalog", async (c) => {
      const result = await listToolCatalog(deps, c.get("auth"));
      if (!result.ok) return toolProblem(c, result.error);
      const body: ToolCatalogResponse = {
        items: result.value.map((item) => ({
          id: item.id,
          name: item.name,
          description: item.description,
          serverUrl: item.serverUrl,
          available: item.available,
          tool:
            item.tool === null
              ? null
              : {
                  id: toPublicId("tool", item.tool.id),
                  needsReconnecting: item.tool.needsReconnecting,
                  authMethod: item.tool.authMethod,
                },
        })),
      };
      return c.json(body, 200);
    })
    // ADR-0168: the agent's level on each active Tool, for its editor; a literal before `/:toolId`.
    .get("/access", validate("query", AgentToolAccessQuery), async (c) => {
      const agentId = fromPublicId("agent", c.req.valid("query").agentId) ?? "";
      const result = await listToolAccessLevels(deps, c.get("auth"), { agentId });
      // Who is not an Owner, or an agent not of the workspace, is answered as for one that does not exist.
      if (!result.ok) return toolProblem(c, { code: "tool_not_found" });
      return c.json(toAccessDto(result.value), 200);
    })
    .get("/:toolId", validate("param", ToolParam), async (c) => {
      const result = await getTool(deps, c.get("auth"), { toolId: toolIdOf(c.req.valid("param")) });
      if (!result.ok) return toolProblem(c, result.error);
      return c.json(toToolDto(result.value), 200);
    })
    // #429: the Tool's "Used by".
    .get("/:toolId/agents", validate("param", ToolParam), async (c) => {
      const result = await listToolUsers(deps, c.get("auth"), toolIdOf(c.req.valid("param")));
      if (!result.ok) return toolProblem(c, result.error);
      const body: ToolUsersResponse = {
        agents: result.value.map((agent) => ({
          id: toPublicId("agent", agent.id),
          name: agent.name,
          archived: agent.archived,
        })),
      };
      return c.json(body, 200);
    })
    // ADR-0168: each active agent's level on the Tool, for the Tool's page and the screen after connecting it.
    .get("/:toolId/access", validate("param", ToolParam), async (c) => {
      const result = await listToolAccessLevels(deps, c.get("auth"), { toolId: toolIdOf(c.req.valid("param")) });
      if (!result.ok) return toolProblem(c, { code: "tool_not_found" });
      return c.json(toAccessDto(result.value), 200);
    })
    .put(
      "/:toolId/access/:agentId",
      validate("param", AgentToolAccessParam),
      validate("json", SetAgentToolAccessBody),
      async (c) => {
        const param = c.req.valid("param");
        const result = await setAgentToolAccess(deps, c.get("auth"), {
          toolId: toolIdOf(param),
          agentId: fromPublicId("agent", param.agentId) ?? "",
          level: c.req.valid("json").level,
        });
        if (!result.ok) return toolProblem(c, { code: "tool_not_found" });
        return c.body(null, 204);
      },
    )
    // ADR-0168: the audit of the Tool's writes that ran without a person's approval, for an Owner.
    .get("/:toolId/unapproved-writes", validate("param", ToolParam), async (c) => {
      const result = await listUnapprovedWrites(deps, c.get("auth"), toolIdOf(c.req.valid("param")));
      if (!result.ok) return toolProblem(c, result.error);
      const body: UnapprovedWritesResponse = {
        items: result.value.map((each) => ({
          approvalId: toPublicId("approval", each.approvalId),
          runId: toPublicId("run", each.runId),
          roomId: toPublicId("room", each.roomId),
          agentId: toPublicId("agent", each.agentId),
          operation: each.operation,
          status: each.status,
          grantedBy: toPublicId("user", each.grantedBy),
          createdAt: each.createdAt.toISOString(),
        })),
      };
      return c.json(body, 200);
    })
    // #1407: what the daily refresh changed in the Tool's list.
    .get("/:toolId/changes", validate("param", ToolParam), async (c) => {
      const result = await listToolOperationChanges(deps, c.get("auth"), toolIdOf(c.req.valid("param")));
      if (!result.ok) return toolProblem(c, result.error);
      const body: ToolOperationChangesResponse = {
        changes: result.value.map((each) => ({
          operation: each.operationName,
          change: each.change,
          before: each.before && operationStateDto(each.before),
          after: each.after && operationStateDto(each.after),
          at: each.createdAt.toISOString(),
        })),
      };
      return c.json(body, 200);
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
    // #642: an Owner reconnects a Tool connected by OAuth, on the same Tool, by the same flow as connecting it.
    .post("/:toolId/reconnect", validate("param", ToolParam), async (c) => {
      const result = await startToolReconnection(deps, c.get("auth"), { toolId: toolIdOf(c.req.valid("param")) });
      if (!result.ok) return toolProblem(c, result.error);
      const answer: StartConnectionResponse = { authorizationUrl: result.value.authorizationUrl };
      return c.json(answer, 200);
    })
    .delete("/:toolId", validate("param", ToolParam), async (c) => {
      const result = await retireTool(deps, c.get("auth"), { toolId: toolIdOf(c.req.valid("param")) });
      if (!result.ok) return toolProblem(c, result.error);
      return c.body(null, 204);
    });
