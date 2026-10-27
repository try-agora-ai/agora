import { expect, it } from "vitest";
import { type ApprovalActor, canDecideApproval } from "./can-decide-approval.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

const ada: ApprovalActor = { type: "user", userId: "ada" };
const atlas: ApprovalActor = { type: "agent", agentId: "atlas" };
const active = (role: "admin" | "member"): RoomAccessFacts => ({ membership: { role, status: "active" } });

// fails if: someone other than an active member of the Room approves or declines a write of a Tool, or an agent does
// (#386, P9 of epic #4)
it.each<{ name: string; actor: ApprovalActor; facts: RoomAccessFacts; expected: boolean }>([
  { name: "an active member", actor: ada, facts: active("member"), expected: true },
  { name: "an active admin", actor: ada, facts: active("admin"), expected: true },
  {
    name: "a suspended member (#304)",
    actor: ada,
    facts: { membership: { role: "admin", status: "suspended" } },
    expected: false,
  },
  { name: "an Owner who only reads the Room", actor: ada, facts: { membership: null }, expected: false },
  { name: "an agent, whatever the facts", actor: atlas, facts: active("admin"), expected: false },
])("decide an approval, $name: $expected", ({ actor, facts, expected }) => {
  expect(canDecideApproval(actor, facts)).toBe(expected);
});
