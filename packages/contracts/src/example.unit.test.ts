import { expect, it } from "vitest";
import { GreetingQuery } from "./example.ts";

// fails if: the contract accepts a name that is empty or made only of spaces
it.each([
  { name: "plain name", input: { name: "Ada" }, want: true },
  { name: "empty name", input: { name: "" }, want: false },
  { name: "only spaces", input: { name: "   " }, want: false },
  { name: "missing field", input: {}, want: false },
  { name: "unknown field", input: { name: "Ada", extra: 1 }, want: false },
  { name: "name with 81 characters", input: { name: "a".repeat(81) }, want: false },
])("GreetingQuery: $name", ({ input, want }) => {
  expect(GreetingQuery.safeParse(input).success).toBe(want);
});

it("GreetingQuery trims surrounding spaces", () => {
  expect(GreetingQuery.parse({ name: "  Ada  " })).toEqual({ name: "Ada" });
});
