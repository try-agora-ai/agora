import { expect, it } from "vitest";
import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { canJoinThemself } from "./can-join-themself.ts";

// fails if: a member of the workspace adds themself to a Room, or an Owner is refused "Join Room" (#21)
it.each<{ name: string; workspaceRole: WorkspaceRole | null; expected: boolean }>([
  { name: "an Owner", workspaceRole: "owner", expected: true },
  { name: "a member", workspaceRole: "member", expected: false },
  { name: "a person no longer in the workspace", workspaceRole: null, expected: false },
])("$name: $expected", ({ workspaceRole, expected }) => {
  expect(canJoinThemself({ workspaceRole })).toBe(expected);
});
