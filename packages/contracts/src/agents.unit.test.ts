import { expect, it } from "vitest";
import {
  AgentAccessRequestBody,
  AgentAccessRequestResponse,
  AgentBody,
  AgentResponse,
  AgentRoomsResponse,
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
