import { expect, it } from "vitest";
import { mustExist } from "./must-exist.ts";

// fails if: a broken invariant goes on with nothing, or a row that is there is refused
it("a row that is there comes back, and a missing one throws", () => {
  const row = { id: "r1" };
  expect(mustExist(row)).toBe(row);
  expect(() => mustExist(undefined)).toThrow("A row its transaction guarantees was not found");
});
