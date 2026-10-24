import { expect, it } from "vitest";
import { canManageRoomCollections } from "./can-manage-room-collections.ts";
import type { RoomAccessFacts } from "./can-read-room.ts";

// fails if: someone other than an active admin of the Room manages its Collections
it.each<{ name: string; facts: RoomAccessFacts; expected: boolean }>([
  { name: "an active admin", facts: { membership: { role: "admin", status: "active" } }, expected: true },
  { name: "an active member", facts: { membership: { role: "member", status: "active" } }, expected: false },
  { name: "a suspended admin (#304)", facts: { membership: { role: "admin", status: "suspended" } }, expected: false },
  { name: "a person outside the Room, an Owner included", facts: { membership: null }, expected: false },
])("manage the Collections of the Room, $name: $expected", ({ facts, expected }) => {
  expect(canManageRoomCollections(facts)).toBe(expected);
});
