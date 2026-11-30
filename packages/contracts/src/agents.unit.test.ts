import { expect, it } from "vitest";
import {
  AgentAccessRequestBody,
  AgentAccessRequestResponse,
  AgentBody,
  AgentKnowledgeImpactBody,
  AgentKnowledgeImpactResponse,
  AgentResponse,
  AgentRoomsResponse,
  ModelListResponse,
  ModelSettingsBody,
  ModelSettingsResponse,
  RoomAgentEntryResponse,
  RoomAgentKnowledgeResponse,
  TalkAudienceBody,
} from "./agents.ts";

const valid = { name: "Atlas", description: "Summarizes the Room", instructions: "Be brief.", model: "gpt-5" };

const nameError = (name: string) => {
  const parsed = AgentBody.safeParse({ ...valid, name });
  return parsed.success ? null : parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
};

// fails if: a name people can type is refused, or one that breaks @name is accepted (#16)
it.each([
  { name: "with spaces and accents", input: "Análise de Mercado", want: null },
  { name: "exactly 30 characters", input: "a".repeat(30), want: null },
  { name: "without the word Agent", input: "Atlas", want: null },
  { name: "empty", input: "", want: ["name: Enter a name for the agent."] },
  { name: "only spaces", input: "   ", want: ["name: Enter a name for the agent."] },
  { name: "31 characters", input: "a".repeat(31), want: ["name: Use at most 30 characters."] },
  { name: "an @", input: "At@las", want: ["name: The name cannot contain @."] },
  { name: "a line break", input: "At\nlas", want: ["name: The name cannot contain line breaks."] },
  { name: "a carriage return", input: "At\rlas", want: ["name: The name cannot contain line breaks."] },
  { name: "a line break at the end", input: "Atlas\n", want: ["name: The name cannot contain line breaks."] },
  { name: "a line break at the start", input: "\r\nAtlas", want: ["name: The name cannot contain line breaks."] },
])("the agent name: $name", ({ input, want }) => {
  expect(nameError(input)).toEqual(want);
});

// fails if: the spaces around the name are kept, so " Atlas" and "Atlas" would be two names
it("trims the spaces around the name", () => {
  expect(AgentBody.parse({ ...valid, name: "  Atlas  " }).name).toBe("Atlas");
});

// fails if: empty instructions, a long description or a missing model pass
it.each([
  {
    name: "empty instructions",
    input: { ...valid, instructions: "  " },
    want: "instructions: Enter the instructions.",
  },
  {
    name: "161-character description",
    input: { ...valid, description: "d".repeat(161) },
    want: "description: Use at most 160 characters.",
  },
  { name: "no model", input: { ...valid, model: "" }, want: "model: Choose a model." },
])("refuses $name", ({ input, want }) => {
  const parsed = AgentBody.safeParse(input);
  expect(parsed.success ? [] : parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`)).toEqual(
    [want],
  );
});

// fails if: the description becomes required
it("accepts an empty description", () => {
  expect(AgentBody.safeParse({ ...valid, description: "" }).success).toBe(true);
});

// #753 (ADR-0082): the Collections an agent knows.

const collection = (n: number) => `collection_0199e5c2-7f3a-7b4c-8d5e-6f708192${String(n).padStart(4, "0")}`;

// fails if: preview knowledge becomes optional or accepts input that the save refuses
it.each([
  { input: { collectionIds: [] }, accepted: true },
  { input: { collectionIds: [collection(1)] }, accepted: true },
  { input: {}, accepted: false },
  { input: { collectionIds: [collection(1), collection(1)] }, accepted: false },
  { input: { collectionIds: Array.from({ length: 21 }, (_, n) => collection(n)) }, accepted: false },
  { input: { collectionIds: ["0199e5c2-7f3a-7b4c-8d5e-6f7081920001"] }, accepted: false },
  { input: { collectionIds: [], instructions: "Unexpected field" }, accepted: false },
])("validates proposed knowledge: $input", ({ input, accepted }) => {
  expect(AgentKnowledgeImpactBody.safeParse(input).success).toBe(accepted);
});

const knowledgeAgent = {
  agentId: "agent_0199e5c2-7f3a-7b4c-8d5e-6f7081920001",
  name: "Atlas",
  archived: false,
  status: "suspended",
  missingAccess: [
    { userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f7081920002", name: "Bruno", collections: [], hiddenCollectionCount: 1 },
  ],
};
const impactRoom = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f7081920003",
  name: "Launch",
  currentStatus: "active",
  status: "suspended",
  missingAccess: knowledgeAgent.missingAccess,
};

// fails if: an active agent or a transition from suspension cannot be represented for the future Knowledge panel
it.each([
  { currentStatus: "active", status: "active" },
  { currentStatus: "active", status: "suspended" },
  { currentStatus: "suspended", status: "active" },
  { currentStatus: "suspended", status: "suspended" },
])("accepts the impact from $currentStatus to $status", ({ currentStatus, status }) => {
  expect(
    AgentKnowledgeImpactResponse.safeParse({ rooms: [{ ...impactRoom, currentStatus, status }], otherRooms: 0 })
      .success,
  ).toBe(true);
});

// fails if: the knowledge contract only accepts suspended agents and drops those still working
it("accepts an active agent without a missing-access reason", () => {
  expect(
    RoomAgentKnowledgeResponse.safeParse({ agents: [{ ...knowledgeAgent, status: "active", missingAccess: [] }] })
      .success,
  ).toBe(true);
});

// fails if: a hidden-only reason cannot be represented or internal Collection fields pass through the contract
it("validates redacted current reasons and proposed impact with strict public fields", () => {
  expect(RoomAgentKnowledgeResponse.safeParse({ agents: [knowledgeAgent] }).success).toBe(true);
  expect(AgentKnowledgeImpactResponse.safeParse({ rooms: [impactRoom], otherRooms: 0 }).success).toBe(true);
  const visible = {
    ...knowledgeAgent.missingAccess[0],
    collections: [{ id: collection(1), name: "Sales playbook" }],
    hiddenCollectionCount: 0,
  };
  expect(
    RoomAgentKnowledgeResponse.safeParse({ agents: [{ ...knowledgeAgent, missingAccess: [visible] }] }).success,
  ).toBe(true);
  expect(
    RoomAgentKnowledgeResponse.safeParse({
      agents: [
        {
          ...knowledgeAgent,
          missingAccess: [
            { ...visible, collections: [{ id: collection(1), name: "Sales playbook", status: "active" }] },
          ],
        },
      ],
    }).success,
  ).toBe(false);
});

// fails if: counts become negative/fractional or agent/Room statuses stop validating
it.each([
  { input: { rooms: [impactRoom], otherRooms: -1 } },
  { input: { rooms: [impactRoom], otherRooms: 0.5 } },
  { input: { rooms: [{ ...impactRoom, status: "removed" }], otherRooms: 0 } },
  { input: { rooms: [{ ...impactRoom, currentStatus: "removed" }], otherRooms: 0 } },
])("refuses invalid impact responses: $input", ({ input }) => {
  expect(AgentKnowledgeImpactResponse.safeParse(input).success).toBe(false);
});

// fails if: an unsupported agent status or a negative/fractional hidden count passes validation
it.each([
  { ...knowledgeAgent, status: "removed" },
  { ...knowledgeAgent, missingAccess: [{ ...knowledgeAgent.missingAccess[0], hiddenCollectionCount: -1 }] },
  { ...knowledgeAgent, missingAccess: [{ ...knowledgeAgent.missingAccess[0], hiddenCollectionCount: 0.5 }] },
])("refuses invalid current knowledge: $status $missingAccess", (agent) => {
  expect(RoomAgentKnowledgeResponse.safeParse({ agents: [agent] }).success).toBe(false);
});
const issues = (input: unknown) => {
  const parsed = AgentBody.safeParse(input);
  return parsed.success ? [] : parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
};

// fails if: the Collections take more than 20, the same one twice, or an id that is not a Collection's
it.each([
  { name: "left out", collectionIds: undefined, want: [] },
  { name: "none", collectionIds: [], want: [] },
  { name: "20", collectionIds: Array.from({ length: 20 }, (_, n) => collection(n)), want: [] },
  {
    name: "21",
    collectionIds: Array.from({ length: 21 }, (_, n) => collection(n)),
    want: ["collectionIds: Choose at most 20 Collections."],
  },
  {
    name: "the same one twice",
    collectionIds: [collection(1), collection(2), collection(1)],
    want: ["collectionIds: Choose each Collection once."],
  },
  { name: "a Tool's id", collectionIds: ["tool_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4"], want: ["collectionIds.0"] },
])("the agent's Collections, $name", ({ collectionIds, want }) => {
  const found = issues({ ...valid, ...(collectionIds === undefined ? {} : { collectionIds }) });
  expect(found.map((issue) => (issue.startsWith("collectionIds.0") ? "collectionIds.0" : issue))).toEqual(want);
});

const ATLAS = {
  id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Atlas",
  description: "",
  instructions: "Be brief.",
  model: { id: "gpt-5", name: "GPT-5" },
  version: 1,
  archived: false,
  createdBy: { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5", name: "Ada" },
  editedBy: { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5", name: "Ada" },
  canManage: true,
  tools: [],
  skills: [],
  collections: [{ id: collection(1), name: "Sales playbook" }],
  hiddenCollectionCount: 1,
};

// fails if: the answer carries more of a Collection than its id and name, or a count that is not a whole number from 0
it.each([
  { name: "named and counted", input: ATLAS, valid: true },
  {
    name: "a Collection with more than its name",
    input: { ...ATLAS, collections: [{ id: collection(1), name: "Sales", items: [] }] },
    valid: false,
  },
  { name: "a negative count", input: { ...ATLAS, hiddenCollectionCount: -1 }, valid: false },
  { name: "a fractional count", input: { ...ATLAS, hiddenCollectionCount: 0.5 }, valid: false },
])("the agent answered, $name: $valid", ({ input, valid }) => {
  expect(AgentResponse.safeParse(input).success).toBe(valid);
});

// fails if: the answer to a person's request for an agent's Collections can name one, or count none (#756, ADR-0082)
it("the answer to a request for an agent's Collections only counts them", () => {
  expect(AgentAccessRequestResponse.safeParse({ hiddenCollectionCount: 2 }).success).toBe(true);
  expect(AgentAccessRequestResponse.safeParse({ hiddenCollectionCount: 0 }).success).toBe(false);
  expect(
    AgentAccessRequestResponse.safeParse({
      hiddenCollectionCount: 1,
      collections: [{ id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a7c1", name: "Pricing" }],
    }).success,
  ).toBe(false);
  expect(AgentAccessRequestBody.safeParse({ eventId: "0199e5c2-7f3a-7b4c-8d5e-6f708192a756" }).success).toBe(true);
  expect(AgentAccessRequestBody.safeParse({ eventId: "not-a-uuid" }).success).toBe(false);
});

// fails if: an agent's Rooms refuse the mark of a Room where it is suspended, or take a mark of another value (#757)
it.each([
  [{ id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Deals", suspended: true }, true],
  [{ id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Deals" }, true],
  [{ id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Deals", suspended: false }, false],
  [{ name: "Deals", suspended: true }, false],
])("an agent's Room %o is read: %s", (room, valid) => {
  expect(AgentRoomsResponse.safeParse({ rooms: [room], otherRooms: 0 }).success).toBe(valid);
});

// #950: fails if: an answer without the default is refused, or reads as having one
it("a list of models without a default reads as none", () => {
  const listed = ModelListResponse.parse({ models: [{ id: "gpt-5", name: "GPT-5", provider: "openai" }] });

  expect(listed.defaultModelId).toBeNull();
});

// #950: fails if: a model id left empty is saved as switched off, or as the default
it.each([
  { disabledProviders: [""], disabledModels: [], defaultModelId: null },
  { disabledProviders: [], disabledModels: [""], defaultModelId: null },
  { disabledProviders: [], disabledModels: [], defaultModelId: "" },
])("the models' choice %j is refused", (body) => {
  expect(ModelSettingsBody.safeParse(body).success).toBe(false);
});

// fails if: the preview of an agent's entry drops who lacks access, or lets an answer without them or with other
// fields through (#945)
it("the preview of an agent's entry carries who lacks access, and nothing else", () => {
  expect(RoomAgentEntryResponse.parse({ missingAccess: knowledgeAgent.missingAccess })).toEqual({
    missingAccess: knowledgeAgent.missingAccess,
  });
  expect(RoomAgentEntryResponse.safeParse({}).success).toBe(false);
  expect(RoomAgentEntryResponse.safeParse({ missingAccess: [], agentId: knowledgeAgent.agentId }).success).toBe(false);
});

// fails if: the web refuses Manage → Models from an API of before #1225, which sends no status, or cannot tell it
// apart from a new one, while both roll out
it("a provider of Manage → Models without a status, from an API of before #1225, reads without one", () => {
  const parsed = ModelSettingsResponse.parse({
    providers: [{ id: "openai", name: "OpenAI", enabled: true, models: [] }],
    defaultModelId: null,
    defaultModelChosen: false,
  });

  expect(parsed.providers[0]?.status).toBeUndefined();
});

// fails if: the whole workspace takes named people or groups, or chosen people take an id of another kind (ADR-0169)
it.each([
  { body: { kind: "workspace", userIds: [], groupIds: [] }, ok: true },
  { body: { kind: "chosen", userIds: [], groupIds: [] }, ok: true },
  { body: { kind: "chosen", userIds: ["user_0199e5c2-7f3a-7b4c-8d5e-000000000003"], groupIds: [] }, ok: true },
  { body: { kind: "workspace", userIds: ["user_0199e5c2-7f3a-7b4c-8d5e-000000000003"], groupIds: [] }, ok: false },
  { body: { kind: "chosen", userIds: [], groupIds: ["user_0199e5c2-7f3a-7b4c-8d5e-000000000003"] }, ok: false },
])("talk audience $body.kind with $body.userIds and $body.groupIds is valid: $ok", ({ body, ok }) => {
  expect(TalkAudienceBody.safeParse(body).success).toBe(ok);
});
