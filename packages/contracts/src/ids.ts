import { z } from "zod";

// ADR-0013: an entity id carries a readable prefix in the API, the addresses and the logs, and is a bare
// UUID v7 in the database. This file is the only place that converts between the two forms.

/** The prefix of each kind of entity. A new entity adds its kind here in the pull request that creates it. */
const PREFIXES = {
  user: "user",
  workspace: "workspace",
  room: "room",
  invite: "invite",
  // #1074 (ADR-0127): the operator's permission for an email to create a workspace.
  signupInvite: "signupinvite",
  // #15: the typing message already accepts an agent author; the agent entity itself comes with its own issue.
  agent: "agent",
  run: "run",
  collection: "collection",
  // #245: the Core's data source (ADR-0042), with the prefix the Core gives it.
  dataSource: "datasource",
  // #246: a Connection of the workspace to a source (glossary), and a file sent to its Library.
  connection: "connection",
  file: "file",
  // ADR-0044, ADR-0046: one document's trip on the Connectors' upsert queue, the id of its workflow.
  upsert: "upsert",
  // ADR-0043, #247: a Connection's credential in the vault, which alone holds its tokens.
  credential: "credential",
  // #1166 (ADR-0133): a device code the vault started to connect a workspace's subscription.
  deviceAuthorization: "deviceauth",
  // #251: one sync of a Connection's connector in the Connectors, the id of its workflow.
  sync: "sync",
  // #318: one read of a Notion connector's roots in the Connectors, the id of its workflow.
  rootsRead: "rootsread",
  // #382: a Tool an Owner bound to a remote MCP server (ADR-0063).
  tool: "tool",
  // #386: a request of an agent's run for a person of the Room to approve a write of a Tool.
  approval: "approval",
  // Launch pack (ADR-0119): a standing "Always allow" of an agent's operation of a Tool.
  approvalRule: "approvalrule",
  // #1405: an agent's request to the Owners for a Tool of the workspace it was not given.
  toolRequest: "toolrequest",
  // #644: a Skill of the workspace's Library.
  skill: "skill",
  // #848: what Metis proposed to create in a personal conversation; its bare id is its event's `eventId`.
  proposal: "proposal",
  // #951: a group of people of the workspace, which only gives access to Collections (ADR-0105).
  group: "group",
  // #997: an email domain of the company, added to the workspace's Security and verified by DNS (ADR-0109).
  domain: "domain",
  // #988 (ADR-0110): an item of a Room's memory, one version of its chain.
  memory: "memory",
  memoryDerivative: "memoryderivative",
  memoryDerivativeVersion: "memoryversion",
  // #1043: a call of a Room, inside it or in an external meeting, with the agents brought to it.
  call: "call",
  // Launch pack: a Routine, an agent's request sent to a Room on a schedule or by a webhook, and one of its firings.
  routine: "routine",
  routineFiring: "firing",
} as const;

type IdKind = keyof typeof PREFIXES;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const patternOf = (kind: IdKind) => new RegExp(`^${PREFIXES[kind]}_(${UUID})$`);

/** `"workspace"`, `"0199…"` → `"workspace_0199…"`. */
export const toPublicId = (kind: IdKind, uuid: string): string => `${PREFIXES[kind]}_${uuid}`;

/** The database form of a public id, or `undefined` when the id is not of this kind. */
export function fromPublicId(kind: IdKind, publicId: string): string | undefined {
  return patternOf(kind).exec(publicId)?.[1];
}

const publicIdSchema = (kind: IdKind) =>
  z.string().regex(patternOf(kind), { error: `Expected a ${kind} id (${PREFIXES[kind]}_…)` });

/**
 * The `eventId` a client generates for a change and keeps for every retry. It is lowered here, once, at the edge: the
 * database compares UUIDs in any case, but a lock or a key built from its text would take two spellings of one
 * eventId for two (#303).
 */
export const EventId = z.uuid().toLowerCase();

export const UserId = publicIdSchema("user");
export const WorkspaceId = publicIdSchema("workspace");
export const RoomId = publicIdSchema("room");
export const InviteId = publicIdSchema("invite");
export const AgentId = publicIdSchema("agent");
export const RunId = publicIdSchema("run");
export const CollectionId = publicIdSchema("collection");
export const DataSourceId = publicIdSchema("dataSource");
export const ConnectionId = publicIdSchema("connection");
export const GroupId = publicIdSchema("group");
export const DomainId = publicIdSchema("domain");
export const RoutineId = publicIdSchema("routine");
export const RoutineFiringId = publicIdSchema("routineFiring");
export const FileId = publicIdSchema("file");
export const ToolId = publicIdSchema("tool");
export const ApprovalId = publicIdSchema("approval");
export const ApprovalRuleId = publicIdSchema("approvalRule");
export const ToolRequestId = publicIdSchema("toolRequest");
export const SkillId = publicIdSchema("skill");
export const ProposalId = publicIdSchema("proposal");
export const MemoryId = publicIdSchema("memory");
export const CallId = publicIdSchema("call");

export const MemoryDerivativeId = publicIdSchema("memoryDerivative");
export const MemoryDerivativeVersionId = publicIdSchema("memoryDerivativeVersion");
