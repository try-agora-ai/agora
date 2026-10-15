import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { canManageMembers } from "./can-manage-members.ts";

// fails if: a member manages the people of the workspace, or an Owner is refused
it.each<{ name: string; actor: AuthContext; expected: boolean }>([
  { name: "an Owner", actor: { userId: "u1", workspaceId: "w1", role: "owner" }, expected: true },
  { name: "a member", actor: { userId: "u2", workspaceId: "w1", role: "member" }, expected: false },
])("$name: $expected", ({ actor, expected }) => {
  expect(canManageMembers(actor)).toBe(expected);
});
