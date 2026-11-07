import { expect, it } from "vitest";
import { canSeeAgent } from "./can-see-agent.ts";

// fails if: outside the Rooms, a member sees an agent whose knowledge they do not all read, an Owner or a reader of
// all of it is refused, an agent without a restricted Collection is hidden, or a person who left sees anything (#945)
it.each([
  { name: "an Owner, without a grant", role: "owner" as const, granted: [], expected: true },
  { name: "a member reading every Collection", role: "member" as const, granted: ["people"], expected: true },
  { name: "a member missing one Collection", role: "member" as const, granted: [], expected: false },
  { name: "a person who left", role: null, granted: ["people"], expected: false },
])("seeing an agent that knows People and an open Collection, $name: $expected", ({ role, granted, expected }) => {
  const person = { role, grantedCollectionIds: granted, openCollectionIds: ["handbook"] };
  expect(canSeeAgent(person, ["people", "handbook"])).toBe(expected);
});

// fails if: an agent without a restricted Collection is hidden from a member, or shown to a person who left
it.each([
  { role: "member" as const, agentCollectionIds: [], expected: true },
  { role: "member" as const, agentCollectionIds: ["handbook"], expected: true },
  { role: null, agentCollectionIds: [], expected: false },
])(
  "an agent knowing $agentCollectionIds, for role $role, is seen: $expected",
  ({ role, agentCollectionIds, expected }) => {
    const person = { role, grantedCollectionIds: [], openCollectionIds: ["handbook"] };
    expect(canSeeAgent(person, agentCollectionIds)).toBe(expected);
  },
);
