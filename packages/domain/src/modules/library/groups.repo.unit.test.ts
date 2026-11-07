import { expect, it } from "vitest";
import { isGroupNameConflict } from "./groups.repo.ts";

const constraint = "workspace_group_workspace_id_name_active_key";

// fails if: an error that is not the unique index of the groups' names is taken for it, or the index's is missed
it.each([
  {
    name: "the index's error, as Drizzle wraps it",
    error: new Error("insert", { cause: { constraint } }),
    expected: true,
  },
  { name: "another index", error: new Error("insert", { cause: { constraint: "other_key" } }), expected: false },
  { name: "a cause without a constraint", error: new Error("insert", { cause: {} }), expected: false },
  { name: "a text cause", error: new Error("insert", { cause: constraint }), expected: false },
  { name: "no cause", error: new Error("insert"), expected: false },
  { name: "a plain object that is not an Error", error: { cause: { constraint } }, expected: false },
  { name: "undefined", error: undefined, expected: false },
])("$name: $expected", ({ error, expected }) => {
  expect(isGroupNameConflict(error)).toBe(expected);
});
