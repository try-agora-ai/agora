import { expect, it } from "vitest";
import { canManageSkills } from "./can-manage-skills.ts";

// fails if: a member of the workspace creates, edits or archives a Skill, or an Owner is refused (#644)
it.each([
  { name: "an Owner", role: "owner" as const, expected: true },
  { name: "a member", role: "member" as const, expected: false },
])("managing the Skills, $name: $expected", ({ role, expected }) => {
  expect(canManageSkills({ role })).toBe(expected);
});
