import { expect, it } from "vitest";
import { canManageGroups } from "./can-manage-groups.ts";

// fails if: a member manages groups, a person who left does, or an Owner is refused (#951, ADR-0105)
it.each([
  { name: "an Owner", role: "owner" as const, expected: true },
  { name: "a member", role: "member" as const, expected: false },
  { name: "a person who left the workspace", role: null, expected: false },
])("managing groups, $name: $expected", ({ role, expected }) => {
  expect(canManageGroups({ role })).toBe(expected);
});
