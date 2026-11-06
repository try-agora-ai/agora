import { expect, it } from "vitest";
import { canSeeCollection } from "./can-see-collection.ts";

// fails if: a member sees a Collection without an active grant, or an Owner or a member with one is refused (#245)
it.each([
  { name: "an Owner without a grant", role: "owner" as const, hasActiveGrant: false, expected: true },
  { name: "an Owner with a grant", role: "owner" as const, hasActiveGrant: true, expected: true },
  { name: "a member with an active grant", role: "member" as const, hasActiveGrant: true, expected: true },
  { name: "a member without an active grant", role: "member" as const, hasActiveGrant: false, expected: false },
])("seeing a Collection, $name: $expected", ({ role, hasActiveGrant, expected }) => {
  expect(canSeeCollection({ role }, { hasActiveGrant })).toBe(expected);
});

// fails if: an open Collection requires a grant or a departed member can read it
it.each([
  { role: "member" as const, expected: true },
  { role: "owner" as const, expected: true },
  { role: null, expected: false },
])("an open Collection with role $role is readable: $expected", ({ role, expected }) => {
  expect(canSeeCollection({ role }, { hasActiveGrant: false, audience: "open" })).toBe(expected);
});
