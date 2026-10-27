import { expect, it } from "vitest";
import type { RoomAccessFacts } from "./can-read-room.ts";
import { canStopRun, type StopActor } from "./can-stop-run.ts";

const ada: StopActor = { type: "user", userId: "ada" };
const atlas: StopActor = { type: "agent", agentId: "atlas" };
const active = (role: "admin" | "member"): RoomAccessFacts => ({ membership: { role, status: "active" } });

// fails if: someone other than an active member of the Room stops a run or removes it from the queue, or an agent does
// (#387, P10 of epic #4)
it.each<{ name: string; actor: StopActor; facts: RoomAccessFacts; expected: boolean }>([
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
])("stop a run, $name: $expected", ({ actor, facts, expected }) => {
  expect(canStopRun(actor, facts)).toBe(expected);
});
