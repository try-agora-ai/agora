import { expect, it } from "vitest";
import { canAdmitRoomMemory } from "./can-change-room-memory.ts";

const actor = { type: "room_memory" as const, workspaceId: "one", roomId: "room-one" };
const facts = { workspaceId: "one", roomId: "room-one", kind: "room" as const, archived: false, memoryEnabled: true };

// fails if: the maintainer identity crosses its Room/workspace, personal scope or shutdown boundary
it.each([
  { change: {}, allowed: true },
  { change: { workspaceId: "two" }, allowed: false },
  { change: { roomId: "room-two" }, allowed: false },
  { change: { kind: "personal" as const }, allowed: false },
  { change: { archived: true }, allowed: false },
  { change: { memoryEnabled: false }, allowed: false },
])("admission with $change is $allowed", ({ change, allowed }) => {
  expect(canAdmitRoomMemory(actor, { ...facts, ...change })).toBe(allowed);
});
