import { expect, it } from "vitest";
import { ToolUsersResponse } from "./tools.ts";

// #429: a Tool's Used by, as the API answers it.

const ATLAS = { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Atlas", archived: false };

// fails if: Used by takes an agent without its public id, name or archived mark, or one with more than those
it.each([
  { name: "an agent with its id, name and mark", agents: [ATLAS], ok: true },
  { name: "no agent", agents: [], ok: true },
  { name: "an agent without the mark", agents: [{ id: ATLAS.id, name: "Atlas" }], ok: false },
  { name: "an agent without a name", agents: [{ id: ATLAS.id, archived: false }], ok: false },
  {
    name: "an agent by its internal id",
    agents: [{ ...ATLAS, id: "0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1" }],
    ok: false,
  },
  { name: "an agent with its instructions", agents: [{ ...ATLAS, instructions: "Be brief." }], ok: false },
])("Used by of a Tool takes $name: $ok", ({ agents, ok }) => {
  expect(ToolUsersResponse.safeParse({ agents }).success).toBe(ok);
});

// fails if: Used by passes without its list of agents, or with more than it
it("Used by of a Tool needs its list of agents, and nothing else", () => {
  expect(ToolUsersResponse.safeParse({}).success).toBe(false);
  expect(ToolUsersResponse.safeParse({ agents: [], total: 0 }).success).toBe(false);
});
