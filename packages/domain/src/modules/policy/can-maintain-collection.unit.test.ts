import { expect, it } from "vitest";
import { canMaintainCollection } from "./can-maintain-collection.ts";

// fails if: reading an open Collection grants management or leaving the workspace preserves management
it.each([
  { role: "owner" as const, isMaintainer: false, expected: true },
  { role: "member" as const, isMaintainer: true, expected: true },
  { role: "member" as const, isMaintainer: false, expected: false },
  { role: null, isMaintainer: true, expected: false },
])("management with role $role and maintainer $isMaintainer: $expected", ({ role, isMaintainer, expected }) => {
  expect(canMaintainCollection({ role }, { isMaintainer })).toBe(expected);
});
