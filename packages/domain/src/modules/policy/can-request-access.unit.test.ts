import { expect, it } from "vitest";
import type { RoomAccessFacts } from "./can-read-room.ts";
import { canRequestAccess } from "./can-request-access.ts";

// fails if: someone other than an active admin of the Room asks the Owners for a person's access to its Collections
it.each<{ name: string; facts: RoomAccessFacts; expected: boolean }>([
  { name: "an active admin", facts: { membership: { role: "admin", status: "active" } }, expected: true },
  { name: "an active member", facts: { membership: { role: "member", status: "active" } }, expected: false },
  { name: "a person outside the Room, an Owner included", facts: { membership: null }, expected: false },
])("request access for the Room, $name: $expected", ({ facts, expected }) => {
  expect(canRequestAccess(facts)).toBe(expected);
});
