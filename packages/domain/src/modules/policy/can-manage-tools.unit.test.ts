import { expect, it } from "vitest";
import { canManageTools } from "./can-manage-tools.ts";

// fails if: a member of the workspace creates, edits or retires a Tool, or an Owner is refused (#382, P5)
it.each([
  { name: "an Owner", role: "owner" as const, expected: true },
  { name: "a member", role: "member" as const, expected: false },
])("managing the Tools, $name: $expected", ({ role, expected }) => {
  expect(canManageTools({ role })).toBe(expected);
});
