import { expect, it } from "vitest";
import type { AuthContext, WorkspaceRole } from "../../platform/auth-context.ts";
import { canManageGroups, canManagePeople, canRemoveFromWorkspace, canSeeUsage } from "./can-manage-people.ts";

const as = (role: WorkspaceRole): AuthContext => ({ userId: "u1", workspaceId: "w1", role });

// fails if: a member manages the people of the workspace, or an Owner or a Manager is refused (#952)
it.each<{ role: WorkspaceRole; expected: boolean }>([
  { role: "owner", expected: true },
  { role: "manager", expected: true },
  { role: "member", expected: false },
])("manage people, $role: $expected", ({ role, expected }) => {
  expect(canManagePeople(as(role))).toBe(expected);
});

// fails if: a person who left the workspace manages groups (#951: groups read the role from the database)
it("manage groups, a person who left the workspace: false", () => {
  expect(canManageGroups({ role: null })).toBe(false);
});

// fails if: a member manages groups or sees Usage, or a Manager is refused (#952)
it.each<{ role: WorkspaceRole; expected: boolean }>([
  { role: "owner", expected: true },
  { role: "manager", expected: true },
  { role: "member", expected: false },
])("manage groups and see Usage, $role: $expected", ({ role, expected }) => {
  expect(canManageGroups(as(role))).toBe(expected);
  expect(canSeeUsage(as(role))).toBe(expected);
});

// fails if: a Manager removes an Owner or another Manager, or a member removes anyone (#952)
it.each<{ actor: WorkspaceRole; target: WorkspaceRole; expected: boolean }>([
  { actor: "owner", target: "owner", expected: true },
  { actor: "owner", target: "manager", expected: true },
  { actor: "owner", target: "member", expected: true },
  { actor: "manager", target: "member", expected: true },
  { actor: "manager", target: "manager", expected: false },
  { actor: "manager", target: "owner", expected: false },
  { actor: "member", target: "member", expected: false },
])("remove from the workspace, $actor removes $target: $expected", ({ actor, target, expected }) => {
  expect(canRemoveFromWorkspace(as(actor), { role: target })).toBe(expected);
});
