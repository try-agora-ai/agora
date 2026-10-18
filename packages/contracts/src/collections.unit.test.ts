import { expect, it } from "vitest";
import { CreateCollectionBody } from "./index.ts";

const drive = "datasource_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4";

// fails if: a name with a line break or only spaces passes, or the name is not trimmed (#245)
it.each([
  { name: "  Sales playbook  ", expected: "Sales playbook" },
  { name: "Sales\nplaybook", expected: undefined },
  { name: "   ", expected: undefined },
  { name: "x".repeat(81), expected: undefined },
])("the Collection name $name gives $expected", ({ name, expected }) => {
  const parsed = CreateCollectionBody.safeParse({ name, items: [] });
  expect(parsed.success ? parsed.data.name : undefined).toBe(expected);
});

// fails if: a whole data source (no node) is refused, an id of another kind passes, or more than 100 items do
it("an item is a data source with or without a node, and a Collection takes at most 100 items", () => {
  const ok = (items: unknown[]) => CreateCollectionBody.safeParse({ name: "Sales", items }).success;

  expect(ok([{ dataSourceId: drive }, { dataSourceId: drive, nodeId: "folder-sales" }])).toBe(true);
  expect(ok([{ dataSourceId: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4" }])).toBe(false);
  expect(ok([{ dataSourceId: drive, nodeId: "" }])).toBe(false);
  expect(ok(Array.from({ length: 101 }, () => ({ dataSourceId: drive })))).toBe(false);
});
