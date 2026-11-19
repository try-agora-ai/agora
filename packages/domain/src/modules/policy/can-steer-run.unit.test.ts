import { expect, it } from "vitest";
import type { RoomKind } from "./can-read-conversation.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";
import { canSteerRun } from "./can-steer-run.ts";

const active = (role: "admin" | "member"): RoomAccessFacts => ({ membership: { role, status: "active" } });

// fails if: a message steers a working run from someone who is not an active member of the Room, or in a personal
// conversation, where ADR-0097 keeps one run at a time (ADR-0122)
it.each<{ name: string; facts: RoomAccessFacts & { kind: RoomKind }; expected: boolean }>([
  { name: "an active member of a Room", facts: { ...active("member"), kind: "room" }, expected: true },
  { name: "an active admin of a Room", facts: { ...active("admin"), kind: "room" }, expected: true },
  {
    name: "a suspended member (#304)",
    facts: { membership: { role: "member", status: "suspended" }, kind: "room" },
    expected: false,
  },
  { name: "an Owner who only reads the Room", facts: { membership: null, kind: "room" }, expected: false },
  { name: "the owner of a personal conversation", facts: { ...active("admin"), kind: "personal" }, expected: false },
])("steer a run, $name: $expected", ({ facts, expected }) => {
  expect(canSteerRun(facts)).toBe(expected);
});
