import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canSeeAllRooms } from "./can-see-all-rooms.ts";

// fails if: a member or a Manager sees All rooms or the Access log, or an Owner is refused (#952)
it.each<{ name: string; actor: AuthContext; expected: boolean }>([
  { name: "an Owner", actor: { userId: "u1", workspaceId: "w1", role: "owner" }, expected: true },
  { name: "a Manager", actor: { userId: "u3", workspaceId: "w1", role: "manager" }, expected: false },
  { name: "a member", actor: { userId: "u2", workspaceId: "w1", role: "member" }, expected: false },
])("$name: $expected", ({ actor, expected }) => {
  expect(canSeeAllRooms(actor)).toBe(expected);
});
