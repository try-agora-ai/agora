import { z } from "zod";
import { AgentId, ApprovalId, CollectionId, RoomId, RunId, ToolId, UserId } from "./ids.ts";

// #382: the Tools an Owner binds to a remote MCP server with a shared account (ADR-0063): Library → Tools. The token
// goes in, once, to the API, which hands it to the vault; it never comes back in an answer.

/** A token of a dedicated account at the server, as the Owner pasted it: a Linear API key, for instance. */
const ToolToken = z.string().trim().min(1).max(4096);
const AccountName = z.string().trim().min(1).max(255);

/**
 * #1401 (ADR-0166): the prefix of a Tool's actions, `<service>_<alias>`, as the Owner gives it at creation: lowercase
 * words joined by one `_`, up to 24. A prefix another Tool of the workspace has, a retired one included, takes the next number; it never changes after.
 */
const ToolPrefix = z
  .string()
  .trim()
  .max(24)
  .regex(/^[a-z0-9]+(_[a-z0-9]+)*$/);

/** Who the Tool is for: one Collection of the workspace, or the whole workspace (`null`). */
const ToolAudienceBody = z.strictObject({ collectionId: CollectionId }).nullable();

/** Body of `POST /library/tools`. The address is checked by the API, which refuses with `tool_server_refused`. */
export const CreateToolBody = z.strictObject({
  name: z.string().trim().min(1).max(80),
  serverUrl: z.string().trim().min(1).max(2048),
  token: ToolToken,
  accountName: AccountName,
  audience: ToolAudienceBody,
  /** #1401: suggested from the service and the account when absent. */
  prefix: ToolPrefix.optional(),
});

/** Body of `PUT /library/tools/:toolId/audience`. */
export const ChangeToolAudienceBody = z.strictObject({ audience: ToolAudienceBody });

/**
 * What an operation of a Tool does (ADR-0168): "Read" (`read`), run without asking; "Write" (`write`), which runs
 * without asking only for an agent at "Read and write"; "Sensitive" (`sensitive`), which always asks a person; "Off"
 * (`off`, ADR-0119), never offered to an agent.
 */
const ToolOperationAccess = z.enum(["read", "write", "sensitive", "off"]);

/**
 * ADR-0168: an agent's access level on a Tool: "Read only" (`read_only`), "Read and write" (`read_write`), a sensitive
 * operation still asks; "Ask for approval" (`ask`), every write asks.
 */
export const ToolAccessLevel = z.enum(["read_only", "read_write", "ask"]);
export type ToolAccessLevel = z.infer<typeof ToolAccessLevel>;

/** ADR-0168: body of `PUT /library/tools/:toolId/access/:agentId`, an Owner setting an agent's level on the Tool. */
export const SetAgentToolAccessBody = z.strictObject({ level: ToolAccessLevel });

/** ADR-0168: the agent and the Tool of `PUT /library/tools/:toolId/access/:agentId`. */
export const AgentToolAccessParam = z.strictObject({ toolId: ToolId, agentId: AgentId });

/** ADR-0168: query of `GET /library/tools/access`, the agent whose levels on every active Tool its editor shows. */
export const AgentToolAccessQuery = z.strictObject({ agentId: AgentId });

/**
 * ADR-0168: response of `GET /library/tools/:toolId/access` (the active agents, each with its level on the Tool, or
 * `null` when its version does not have the Tool) and of `GET /library/tools/access?agentId=` (the agent's level on
 * each active Tool). For an Owner only.
 */
export const AgentToolAccessResponse = z.strictObject({
  items: z.array(
    z.strictObject({
      agent: z.strictObject({ id: AgentId, name: z.string() }),
      tool: z.strictObject({ id: ToolId, name: z.string() }),
      level: ToolAccessLevel.nullable(),
    }),
  ),
});
export type AgentToolAccessResponse = z.infer<typeof AgentToolAccessResponse>;

/** Body of `PUT /library/tools/:toolId/operations`: how the Owner classifies the operations named; the others stay. */
export const ClassifyToolOperationsBody = z.strictObject({
  operations: z
    .array(z.strictObject({ name: z.string().min(1).max(128), access: ToolOperationAccess }))
    .min(1)
    .max(500),
});

/**
 * Body of `POST /library/tools/:toolId/token`, "Update list": the token, the same or a new one, with which the
 * operations are read again; and the account it is of, when it changed.
 */
export const ReplaceToolTokenBody = z.strictObject({ token: ToolToken, accountName: AccountName.optional() });

/**
 * #642: body of `POST /library/tools/oauth/start`: the Tool an Owner connects by the OAuth of its MCP server, created
 * at the return with the account authorized there. The answer is `StartConnectionResponse`.
 */
export const StartToolOAuthBody = z.strictObject({
  name: z.string().trim().min(1).max(80),
  serverUrl: z.string().trim().min(1).max(2048),
  audience: ToolAudienceBody,
  /** #624 (ADR-0078): the workspace's shared account, or each member's own; shared when absent. */
  accountMode: z.enum(["shared", "personal"]).optional(),
  /** #1401: suggested from the server when absent. */
  prefix: ToolPrefix.optional(),
});

/**
 * #642: why the return of a Tool's OAuth did not create or reconnect it, in the `error` of the web's address it
 * redirects to: those of a source's return (`ConnectionErrorCode`), the Tool or the audience gone, and the server's
 * refusals when the Run Worker listed its operations (`tool_oauth_unavailable`: no token could be read for it).
 */
export const ToolOAuthErrorCode = z.enum([
  "oauth_state_invalid",
  "oauth_denied",
  "oauth_code_refused",
  "provider_unavailable",
  "forbidden",
  "tool_not_found",
  "audience_not_found",
  "tool_server_refused",
  "tool_server_unavailable",
  "tool_token_refused",
  "tool_oauth_unavailable",
]);
export type ToolOAuthErrorCode = z.infer<typeof ToolOAuthErrorCode>;

/** The Tool of the routes under `/library/tools/:toolId`. */
export const ToolParam = z.strictObject({ toolId: ToolId });

/**
 * An operation of a Tool: "Read" (`read`) or "Needs approval" (`write`), as the Owner classified it, and the server's
 * own word that it only reads (`readOnlyHint`), a suggestion the screen shows apart (P7). `problem` (#1402): why no
 * agent is offered it, its input schema being one the run cannot offer; `null` when it can be.
 */
const ToolOperationResponse = z.strictObject({
  name: z.string(),
  description: z.string().nullable(),
  inputSchema: z.record(z.string(), z.unknown()),
  access: ToolOperationAccess,
  readOnlyHint: z.boolean(),
  /**
   * ADR-0168: where `access` came from: the server's annotation, the verb of its name, the judge, an Owner, or
   * `judge_pending` (sensitive until the judge answers); null for an operation listed before ADR-0168, and from an API
   * before it.
   */
  classifiedBy: z.enum(["annotation", "verb", "judge", "judge_pending", "owner"]).nullable().default(null),
  problem: z.string().nullable(),
});

/** A Tool: "Connected by <person> on <date>" under the account named, its audience and its operations, never its token. */
export const ToolResponse = z.strictObject({
  id: ToolId,
  name: z.string(),
  /**
   * #1401 (ADR-0166): the stable start of the names of its actions, `<prefix>__<operation>`. Always sent; optional only
   * so a web published first still reads an API from before it.
   */
  prefix: z.string().optional(),
  serverUrl: z.string(),
  audience: z.strictObject({ collectionId: CollectionId, name: z.string() }).nullable(),
  account: z.strictObject({ name: z.string() }),
  connectedBy: z.strictObject({ id: UserId, name: z.string().nullable() }),
  connectedAt: z.iso.datetime(),
  /** #390: a run's server refused the token kept (#384); the Tool applies in no Room until an Owner gives a new one. */
  needsReconnecting: z.boolean(),
  /** #405: when the server first refused that token; null while it needs no reconnecting, or for a refusal before #405. */
  needsReconnectingSince: z.iso.datetime().nullable(),
  /** #642: reconnected by a new API key (`POST …/token`) or by the server's OAuth (`POST …/reconnect`). */
  authMethod: z.enum(["api_key", "oauth"]),
  /** #624: the shared account, or each member's own. */
  accountMode: z.enum(["shared", "personal"]),
  /** #624: how many people connected their own account on a personal Tool; never who. */
  connectedAccounts: z.number().int().nonnegative(),
  operations: z.array(ToolOperationResponse),
});
export type ToolResponse = z.infer<typeof ToolResponse>;

/**
 * #623: response of `GET /library/tools/catalog`, the remote MCP servers "Add tool" offers, in the catalog's order:
 * whether each can be connected here (a server that registers no client needs the operator's), and the Tool already
 * bound to its server, Connected or to Reconnect.
 */
export const ToolCatalogResponse = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      description: z.string(),
      serverUrl: z.string(),
      available: z.boolean(),
      tool: z
        .strictObject({ id: ToolId, needsReconnecting: z.boolean(), authMethod: z.enum(["api_key", "oauth"]) })
        .nullable(),
    }),
  ),
});
export type ToolCatalogResponse = z.infer<typeof ToolCatalogResponse>;

/**
 * #624 (ADR-0078): response of `GET /me/tools`, the personal Tools the person may connect their own account to, or has
 * one on, with when they connected it (`null`: not connected). Only theirs: nobody sees another person's account.
 */
export const OwnToolAccountListResponse = z.strictObject({
  tools: z.array(
    z.strictObject({
      toolId: ToolId,
      name: z.string(),
      serverUrl: z.string(),
      audience: z.strictObject({ collectionId: CollectionId, name: z.string() }).nullable(),
      connectedAt: z.iso.datetime().nullable(),
      /** #625: a run's server refused the person's account: they connect it again. */
      needsReconnecting: z.boolean(),
    }),
  ),
});
export type OwnToolAccountListResponse = z.infer<typeof OwnToolAccountListResponse>;

/**
 * #429: response of `GET /library/tools/:toolId/agents`, the Tool's "Used by": the agents whose current version has
 * it, by name, archived ones marked.
 */
export const ToolUsersResponse = z.strictObject({
  agents: z.array(z.strictObject({ id: AgentId, name: z.string(), archived: z.boolean() })),
});
export type ToolUsersResponse = z.infer<typeof ToolUsersResponse>;

/** #1407: an operation as a change of a Tool's list recorded it: its description, its schema and how it may be used. */
const ToolOperationState = z.strictObject({
  description: z.string().nullable(),
  inputSchema: z.record(z.string(), z.unknown()),
  access: ToolOperationAccess,
});

/**
 * #1407 (ADR-0063, amended): response of `GET /library/tools/:toolId/changes`, what the daily refresh of the Tool's list
 * changed, the most recent first: an operation the server started offering (`before` null), one whose description or
 * schema changed, or one it stopped offering (`after` null).
 */
export const ToolOperationChangesResponse = z.strictObject({
  changes: z.array(
    z.strictObject({
      operation: z.string(),
      change: z.enum(["added", "changed", "removed"]),
      before: ToolOperationState.nullable(),
      after: ToolOperationState.nullable(),
      at: z.iso.datetime(),
    }),
  ),
});
export type ToolOperationChangesResponse = z.infer<typeof ToolOperationChangesResponse>;

/** Response of `GET /library/tools`: the oldest first. */
export const ToolListResponse = z.strictObject({ tools: z.array(ToolResponse) });
export type ToolListResponse = z.infer<typeof ToolListResponse>;

/**
 * #422: a Tool of the Room's agents in Room settings, read only: the agents that have it, how many of its operations
 * are "Read" and "Needs approval", and why the Room filters it (`null` when a run may use it there now).
 */
const RoomToolResponse = z.strictObject({
  id: ToolId,
  name: z.string(),
  agents: z.array(z.strictObject({ id: AgentId, name: z.string() })),
  read: z.number().int().nonnegative(),
  needsApproval: z.number().int().nonnegative(),
  filtered: z.enum(["needs_reconnecting", "audience_not_in_room"]).nullable(),
});

/** Response of `GET /rooms/:roomId/tools`; `canManageTools` is whether the reader may open Library → Tools. */
export const RoomToolListResponse = z.strictObject({
  tools: z.array(RoomToolResponse),
  canManageTools: z.boolean(),
});
export type RoomToolListResponse = z.infer<typeof RoomToolListResponse>;

/**
 * ADR-0168: response of `GET /library/tools/:toolId/unapproved-writes`, the Tool's writes that an agent's "Read and
 * write" level ran without a person's approval, the most recent 50 first: the Room's request, never its arguments.
 */
export const UnapprovedWritesResponse = z.strictObject({
  items: z.array(
    z.strictObject({
      approvalId: ApprovalId,
      runId: RunId,
      roomId: RoomId,
      agentId: AgentId,
      operation: z.string(),
      status: z.string(),
      grantedBy: UserId,
      createdAt: z.iso.datetime(),
    }),
  ),
});
export type UnapprovedWritesResponse = z.infer<typeof UnapprovedWritesResponse>;
