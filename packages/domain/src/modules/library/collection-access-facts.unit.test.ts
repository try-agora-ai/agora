import { expect, it } from "vitest";
import { collectionAccessFor } from "./collection-access-facts.ts";

// fails if: absent memberships/grants gain access, known grants are discarded, or another person's facts are used
it("access facts default to no membership and no grants, retaining known grants and open knowledge", () => {
  const roles = new Map([
    ["grace", "member"],
    ["ada", "owner"],
  ] as const);
  const grants = new Map([["grace", ["payroll"]]]);
  expect(collectionAccessFor("grace", roles, grants, ["people"])).toEqual({
    role: "member",
    grantedCollectionIds: ["payroll"],
    openCollectionIds: ["people"],
  });
  expect(collectionAccessFor("ada", roles, grants, ["people"])).toEqual({
    role: "owner",
    grantedCollectionIds: [],
    openCollectionIds: ["people"],
  });
  expect(collectionAccessFor("departed", roles, grants, [])).toEqual({
    role: null,
    grantedCollectionIds: [],
    openCollectionIds: [],
  });
});
