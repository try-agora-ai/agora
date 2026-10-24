import { expect, it } from "vitest";
import type { WorkspaceRole } from "../../platform/auth-context.ts";
import { missingCollections } from "./missing-collections.ts";

// fails if: a member is said to read a Collection they hold no grant to, an Owner is said to lack one, or a person no
// longer in the workspace is said to read any
it.each<{ name: string; role: WorkspaceRole | null; granted: string[]; required: string[]; expected: string[] }>([
  { name: "a member with every grant", role: "member", granted: ["a", "b"], required: ["a", "b"], expected: [] },
  {
    name: "a member with one grant",
    role: "member",
    granted: ["b", "z"],
    required: ["a", "b", "c"],
    expected: ["a", "c"],
  },
  { name: "a member with no grant", role: "member", granted: [], required: ["a"], expected: ["a"] },
  { name: "an Owner without grants", role: "owner", granted: [], required: ["a", "b"], expected: [] },
  {
    name: "a person no longer in the workspace",
    role: null,
    granted: ["a"],
    required: ["a", "b"],
    expected: ["a", "b"],
  },
  { name: "nothing required", role: "member", granted: [], required: [], expected: [] },
])("the Collections $name lacks", ({ role, granted, required, expected }) => {
  expect(missingCollections({ role, grantedCollectionIds: granted }, required)).toEqual(expected);
});
