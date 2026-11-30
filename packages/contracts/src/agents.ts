import { z } from "zod";
import { AgentId, CollectionId, EventId, GroupId, RoomId, SkillId, ToolId, UserId } from "./ids.ts";

// The catalog of agents of the workspace (#16): Library → Agents.

/**
 * People mention an agent with `@name`, so the name has no `@` and stays on one line. Spaces and accents are fine,
 * and it does not need the word "Agent".
 */
export const AgentName = z
  .string()
  // Before the trim, which would drop a line break at either end and let "Atlas\n" through (#16).
  .refine((name) => !/[\r\n\u2028\u2029]/.test(name), { error: "The name cannot contain line breaks." })
  .trim()
  .min(1, { error: "Enter a name for the agent." })
  .max(30, { error: "Use at most 30 characters." })
  .refine((name) => !name.includes("@"), { error: "The name cannot contain @." });

/**
 * #1302: how much the agent's model reasons before it answers. A model that cannot reason, or not at this level, runs
 * at the nearest level it can.
 */
export const ReasoningLevel = z.enum(["off", "low", "medium", "high"]);
export type ReasoningLevel = z.infer<typeof ReasoningLevel>;

/** Body of `POST /agents` and `PUT /agents/:agentId`: every field of the agent, also the unchanged ones. */
export const AgentBody = z.strictObject({
  name: AgentName,
  description: z.string().trim().max(160, { error: "Use at most 160 characters." }),
  instructions: z
    .string()
    .trim()
    .min(1, { error: "Enter the instructions." })
    .max(20_000, { error: "Use at most 20,000 characters." }),
  /** The id of one of the models of `GET /agents/models`; the API refuses any other. */
  model: z.string().min(1, { error: "Choose a model." }).max(200),
  /** #1302: left out, a new agent reasons at `low` and an edit keeps the agent's level. */
  reasoningLevel: ReasoningLevel.optional(),
  /**
   * #384: the Tools of the workspace the agent may use, each once (P8); the API refuses one that is not an active Tool
   * of the workspace. Left out, a new agent has none and an edit keeps the agent's; an empty list takes them away.
   */
  toolIds: z
    .array(ToolId)
    .max(20, { error: "Choose at most 20 Tools." })
    .refine((ids) => new Set(ids).size === ids.length, { error: "Choose each Tool once." })
    .optional(),
  /**
   * #644: the Skills of the workspace the agent uses, each once; the API refuses one that is not an active Skill of the
   * workspace, unless the agent already has it. Left out, kept as the Tools are; an empty list takes them away.
   */
  skillIds: z
    .array(SkillId)
    .max(20, { error: "Choose at most 20 Skills." })
    .refine((ids) => new Set(ids).size === ids.length, { error: "Choose each Skill once." })
    .optional(),
  /**
   * #753 (ADR-0082): the Collections the agent knows, each once; the API refuses the whole save when one is not an active
   * Collection of the workspace, and whoever does not read every Collection of the agent, before and after, cannot save.
   * Left out, kept as the Tools are; an empty list takes them away.
   */
  collectionIds: z
    .array(CollectionId)
    .max(20, { error: "Choose at most 20 Collections." })
    .refine((ids) => new Set(ids).size === ids.length, { error: "Choose each Collection once." })
    .optional(),
});
export type AgentBody = z.infer<typeof AgentBody>;

/** Body of `POST /agents/:agentId/restore`: a new name, when another agent took this one while it was archived. */
export const RestoreAgentBody = z.strictObject({ name: AgentName.optional() });

export const AgentParam = z.strictObject({ agentId: AgentId });

const Model = z.strictObject({ id: z.string(), name: z.string(), provider: z.string() });

/**
 * Response of `GET /agents/models`: the models an agent can use, from every provider the workspace left on, and the one
 * a new agent starts with (#950); `null` when the Owner chose none.
 */
export const ModelListResponse = z.strictObject({
  models: z.array(Model),
  // A default of `null`: an answer from before #950 had no default.
  defaultModelId: z.string().nullable().default(null),
});
export type ModelListResponse = z.infer<typeof ModelListResponse>;

const ModelSettingsModel = z.strictObject({ id: z.string(), name: z.string(), enabled: z.boolean() });

/**
 * Response of `GET` and `PUT /models`, Manage → Models (#950): each provider of the workspace's catalog and its models,
 * with their switches. A model's `enabled` is its own; a provider switched off leaves none of its models usable.
 */
export const ModelSettingsResponse = z.strictObject({
  providers: z.array(
    z.strictObject({
      id: z.string(),
      name: z.string(),
      enabled: z.boolean(),
      /**
       * #1225: whether the provider can be used now. `not_configured`: the LLM gateway has no model of it;
       * `unreachable`: the gateway did not answer. A provider that is not ready has no models. Absent only in an answer
       * of an API from before #1225, which had only ready providers: the page tells that API by it while both roll out.
       */
      status: z.enum(["ready", "not_configured", "unreachable"]).optional(),
      models: z.array(ModelSettingsModel),
    }),
  ),
  /** The default of a new agent (#1155: every workspace with a model on has one); `null` only when no model is on. */
  defaultModelId: z.string().nullable(),
  /** #1155: whether the Owner chose that default; when not, it follows the catalog (GPT-6 Luna, else the first on). */
  defaultModelChosen: z.boolean(),
});
export type ModelSettingsResponse = z.infer<typeof ModelSettingsResponse>;

/** Body of `PUT /models`: the whole choice, what is switched off and the default of a new agent. */
export const ModelSettingsBody = z.strictObject({
  disabledProviders: z.array(z.string().min(1)).max(50),
  disabledModels: z.array(z.string().min(1)).max(200),
  defaultModelId: z.string().min(1).nullable(),
  /**
   * #1225: the providers and models the page showed; the saved choice of any other stays as it was, so a model the
   * LLM gateway lists again meanwhile is not switched back on by this save. Absent from a page before #1225.
   */
  shown: z
    .strictObject({ providers: z.array(z.string().min(1)).max(50), models: z.array(z.string().min(1)).max(200) })
    .optional(),
});
export type ModelSettingsBody = z.infer<typeof ModelSettingsBody>;

/**
 * #1166 (ADR-0133): a ChatGPT subscription of the workspace in Manage → Models, with the `subscription_models` feature
 * on (ADR-0132). `connecting`: a device code is waiting for the person at the provider. `connected`: the vault holds the
 * credential; `valid` is `false` once the provider stopped taking it, and the Owner connects again. No token reaches
 * the API nor the web.
 */
export const ModelSubscriptionResponse = z.discriminatedUnion("state", [
  z.strictObject({ provider: z.literal("openai-codex"), state: z.literal("not_connected") }),
  z.strictObject({ provider: z.literal("openai-codex"), state: z.literal("connecting") }),
  z.strictObject({
    provider: z.literal("openai-codex"),
    state: z.literal("connected"),
    account: z.strictObject({ id: z.string(), email: z.string().nullable() }),
    connectedAt: z.iso.datetime(),
    valid: z.boolean(),
  }),
]);
export type ModelSubscriptionResponse = z.infer<typeof ModelSubscriptionResponse>;

/** Response of `POST /models/subscriptions/openai-codex/connect`: what the screen shows while the person signs in. */
export const ModelSubscriptionDeviceCode = z.strictObject({
  verificationUri: z.url(),
  userCode: z.string().min(1),
  /** The screen asks again no sooner than this. */
  intervalSeconds: z.number().int().nonnegative(),
  expiresAt: z.iso.datetime(),
});
export type ModelSubscriptionDeviceCode = z.infer<typeof ModelSubscriptionDeviceCode>;

/**
 * Response of `POST /models/subscriptions/openai-codex/poll`: `pending` and `slow_down` ask again later; `connected`
 * carries the subscription; `denied` and `expired` end the attempt, and connecting again starts another.
 */
export const ModelSubscriptionPoll = z.discriminatedUnion("status", [
  z.strictObject({ status: z.enum(["pending", "slow_down", "denied", "expired"]) }),
  z.strictObject({ status: z.literal("connected"), subscription: ModelSubscriptionResponse }),
]);
export type ModelSubscriptionPoll = z.infer<typeof ModelSubscriptionPoll>;

/** A person as the agent card names them; `name` is `null` once they left the workspace. */
const Author = z.strictObject({ id: UserId, name: z.string().nullable() });

/** An agent of the catalog, as any person of the workspace sees it. */
export const AgentResponse = z.strictObject({
  id: AgentId,
  name: z.string(),
  description: z.string(),
  instructions: z.string(),
  /** `name` is the id itself when the model is no longer offered. */
  model: z.strictObject({ id: z.string(), name: z.string() }),
  /** #1302: the current version's; `low` from an API before #1302. */
  reasoningLevel: ReasoningLevel.default("low"),
  /** The number of the current version: 1 when created, one more on each saved change. */
  version: z.number().int().positive(),
  archived: z.boolean(),
  createdBy: Author,
  /** Who saved the current version; `null` when Agora saved it itself, for the reason in `editReason` (#1309). */
  editedBy: Author.nullable(),
  /**
   * #1309: why Agora saved the current version itself: `model_retired` moved the agent off a model no longer offered,
   * to GPT-6 Luna. `null` for a version a person saved, and from an API before #1309.
   */
  editReason: z.enum(["model_retired"]).nullable().default(null),
  /** Whether the person asking may edit, archive and restore it. */
  canManage: z.boolean(),
  /** #384: the active Tools of the current version, by name. Choosing one grants nothing: the Room decides. */
  tools: z.array(z.strictObject({ id: ToolId, name: z.string() })),
  /** #644: the Skills of the current version, by name; an archived one still works for the agent (ADR-0080). */
  skills: z.array(z.strictObject({ id: SkillId, name: z.string(), archived: z.boolean() })),
  /**
   * #753 (ADR-0082): the active Collections of the current version the person asking reads, by name; the others only
   * counted, so their names never reach someone who cannot see them.
   */
  collections: z.array(z.strictObject({ id: CollectionId, name: z.string() })),
  hiddenCollectionCount: z.number().int().min(0),
  /** #1043 (F8): the address to invite the agent to a Google Calendar event; null where invites are not configured. */
  inviteEmail: z.string().nullable().optional(),
});
export type AgentResponse = z.infer<typeof AgentResponse>;

/**
 * Response of `GET /agents/tools` (#390, P8): the active Tools of the workspace an agent may be given, the oldest first,
 * for whoever creates agents. Who each one is for, by the Collection's name (`null`, the whole workspace); never its
 * token, account nor operations, which only an Owner sees in Library → Tools.
 */
export const AgentToolChoiceListResponse = z.strictObject({
  tools: z.array(
    z.strictObject({
      id: ToolId,
      name: z.string(),
      serverUrl: z.string(),
      audience: z.strictObject({ name: z.string() }).nullable(),
    }),
  ),
});
export type AgentToolChoiceListResponse = z.infer<typeof AgentToolChoiceListResponse>;

/**
 * Response of `GET /agents/skills` (#644): the active Skills of the workspace an agent may be given, by name, for whoever
 * creates agents. What the choice needs: the name and the description.
 */
export const AgentSkillChoiceListResponse = z.strictObject({
  skills: z.array(z.strictObject({ id: SkillId, name: z.string(), description: z.string() })),
});
export type AgentSkillChoiceListResponse = z.infer<typeof AgentSkillChoiceListResponse>;

/** Response of `GET /agents`: every agent of the workspace, archived ones included, by name. */
export const AgentListResponse = z.strictObject({
  agents: z.array(AgentResponse),
  /** Whether the person asking may create agents: "New agent" shows only then. */
  canCreate: z.boolean(),
});
export type AgentListResponse = z.infer<typeof AgentListResponse>;

/**
 * Response of `GET /agents/:agentId/rooms`: the Rooms the agent is in that the person is a member of, and how many
 * others there are (#17). The confirmation of archiving names the first and only counts the others. #757: a Room where
 * the agent is suspended counts too, marked `suspended`.
 */
export const AgentRoomsResponse = z.strictObject({
  rooms: z.array(z.strictObject({ id: RoomId, name: z.string(), suspended: z.literal(true).optional() })),
  otherRooms: z.number().int().min(0),
});
export type AgentRoomsResponse = z.infer<typeof AgentRoomsResponse>;

/** Current access only: hidden Collections are counted without their ids or names (ADR-0082). */
const MissingKnowledgeAccess = z.strictObject({
  userId: UserId,
  name: z.string(),
  collections: z.array(z.strictObject({ id: CollectionId, name: z.string() })),
  hiddenCollectionCount: z.number().int().min(0),
});

/** GET /rooms/:roomId/agent-knowledge: present agents, including suspended ones. */
export const RoomAgentKnowledgeResponse = z.strictObject({
  agents: z.array(
    z.strictObject({
      agentId: AgentId,
      name: z.string(),
      archived: z.boolean(),
      status: z.enum(["active", "suspended"]),
      missingAccess: z.array(MissingKnowledgeAccess),
    }),
  ),
});
export type RoomAgentKnowledgeResponse = z.infer<typeof RoomAgentKnowledgeResponse>;

/**
 * GET /rooms/:roomId/agents/:agentId/entry (#945): before an admin of the Room adds the agent, the active members who do
 * not read what it knows, so would keep it out (ADR-0082); empty when it can enter.
 */
export const RoomAgentEntryResponse = z.strictObject({ missingAccess: z.array(MissingKnowledgeAccess) });
export type RoomAgentEntryResponse = z.infer<typeof RoomAgentEntryResponse>;

/** POST /agents/:agentId/knowledge-impact: the complete proposed knowledge, including an empty selection. */
export const AgentKnowledgeImpactBody = z.strictObject({ collectionIds: AgentBody.shape.collectionIds.unwrap() });

/** Only Rooms the editor participates in are named, as in AgentRoomsResponse. */
export const AgentKnowledgeImpactResponse = z.strictObject({
  rooms: z.array(
    z.strictObject({
      id: RoomId,
      name: z.string(),
      currentStatus: z.enum(["active", "suspended"]),
      status: z.enum(["active", "suspended"]),
      missingAccess: z.array(MissingKnowledgeAccess),
    }),
  ),
  otherRooms: z.number().int().min(0),
});
export type AgentKnowledgeImpactResponse = z.infer<typeof AgentKnowledgeImpactResponse>;

/**
 * Body of `POST /agents/:agentId/access-requests` (#756, ADR-0082): a person asks the Owners, for themself, for the
 * access to the Collections of the agent they do not read. A resend of the same `eventId` emails nobody again.
 */
export const AgentAccessRequestBody = z.strictObject({ eventId: EventId });
export type AgentAccessRequestBody = z.infer<typeof AgentAccessRequestBody>;

/**
 * Response of `POST /agents/:agentId/access-requests`: how many Collections were asked for. The person does not read
 * them, so none is named (ADR-0082); the Owners' email names them.
 */
export const AgentAccessRequestResponse = z.strictObject({ hiddenCollectionCount: z.number().int().positive() });
export type AgentAccessRequestResponse = z.infer<typeof AgentAccessRequestResponse>;

/**
 * ADR-0169: who talks to the agent in a personal conversation: `workspace`, anyone of the workspace (the default); or
 * `chosen`, the people and groups named, besides who manages the agent.
 */
const TalkAudienceKind = z.enum(["workspace", "chosen"]);

/** Body of `PUT /agents/:agentId/talk-audience`; with `workspace`, no one is named. */
export const TalkAudienceBody = z
  .strictObject({
    kind: TalkAudienceKind,
    userIds: z.array(UserId).max(200),
    groupIds: z.array(GroupId).max(100),
  })
  .refine((body) => body.kind === "chosen" || (body.userIds.length === 0 && body.groupIds.length === 0), {
    error: "Name people and groups only for chosen people and groups.",
    path: ["kind"],
  });
export type TalkAudienceBody = z.infer<typeof TalkAudienceBody>;

/** Response of `GET` and `PUT /agents/:agentId/talk-audience`: the people (a name `null` once gone) and the groups. */
export const TalkAudienceResponse = z.strictObject({
  kind: TalkAudienceKind,
  people: z.array(z.strictObject({ id: UserId, name: z.string().nullable() })),
  groups: z.array(z.strictObject({ id: GroupId, name: z.string() })),
  canChange: z.boolean(),
  /** For who may change it: the people and the groups of the workspace to choose from; `null` for anyone else. */
  choices: z
    .strictObject({
      people: z.array(z.strictObject({ id: UserId, name: z.string() })),
      groups: z.array(z.strictObject({ id: GroupId, name: z.string() })),
    })
    .nullable(),
});
export type TalkAudienceResponse = z.infer<typeof TalkAudienceResponse>;
