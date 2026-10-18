import { expect, it } from "vitest";
import { canManageLibrary } from "./can-manage-library.ts";

// fails if: a member of the workspace manages the Library, or an Owner is refused (#245, DEC-061)
it.each([
  { name: "an Owner", role: "owner" as const, expected: true },
  { name: "a member", role: "member" as const, expected: false },
])("managing the Library, $name: $expected", ({ role, expected }) => {
  expect(canManageLibrary({ role })).toBe(expected);
});
