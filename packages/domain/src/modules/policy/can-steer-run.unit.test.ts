import { expect, it } from "vitest";
import type { RoomAccessFacts } from "./can-read-room.ts";
import { canSteerRun } from "./can-steer-run.ts";

const active = (role: "admin" | "member"): RoomAccessFacts => ({ membership: { role, status: "active" } });

// fails if: a message steers a working run from someone who is not an active member of the Room, or in a personal
// conversation, where ADR-0097 keeps one run at a time (ADR-0122)
it.each<{ name: string; facts: RoomAccessFacts & { personal: boolean }; expected: boolean }>([
  { name: "an active member of a Room", facts: { ...active("member"), personal: false }, expected: true },
  { name: "an active admin of a Room", facts: { ...active("admin"), personal: false }, expected: true },
  {
    name: "a suspended member (#304)",
    facts: { membership: { role: "member", status: "suspended" }, personal: false },
    expected: false,
  },
  { name: "an Owner who only reads the Room", facts: { membership: null, personal: false }, expected: false },
  { name: "the owner of a personal conversation", facts: { ...active("admin"), personal: true }, expected: false },
])("steer a run, $name: $expected", ({ facts, expected }) => {
  expect(canSteerRun(facts)).toBe(expected);
});
