import { expect, it } from "vitest";
import { CollectionRoomsResponse, CreateCollectionBody } from "./index.ts";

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

// fails if: a Collection's Used by takes a Room without its public id or name, a negative count, or more than both
it("Used by of a Collection takes the Rooms by public id and name and a count of the others, and nothing else", () => {
  const launch = { id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a7c1", name: "Launch" };
  const ok = (body: unknown) => CollectionRoomsResponse.safeParse(body).success;
  expect(ok({ rooms: [launch], otherRooms: 2 })).toBe(true);
  expect(ok({ rooms: [], otherRooms: 0 })).toBe(true);
  expect(ok({ rooms: [{ id: launch.id }], otherRooms: 0 })).toBe(false);
  expect(ok({ rooms: [{ ...launch, id: "0199e5c2-7f3a-7b4c-8d5e-6f708192a7c1" }], otherRooms: 0 })).toBe(false);
  expect(ok({ rooms: [], otherRooms: -1 })).toBe(false);
  expect(ok({ rooms: [] })).toBe(false);
  expect(ok({ rooms: [], otherRooms: 0, agents: [] })).toBe(false);
});

// fails if: validating a legacy request adds audience or description before the client sends it
it.each([
  { input: { name: " Docs ", items: [] }, expected: { name: "Docs", items: [] } },
  { input: { name: "Docs", items: [], audience: "open" }, expected: { name: "Docs", items: [], audience: "open" } },
  {
    input: { name: "Docs", items: [], description: " Notes " },
    expected: { name: "Docs", items: [], description: "Notes" },
  },
])("creation preserves only the supplied optional fields: $input", ({ input, expected }) => {
  expect(CreateCollectionBody.parse(input)).toEqual(expected);
});

// fails if: optional metadata rejects valid explicit choices or accepts invalid values or oversized descriptions
it("creation still validates explicit audience and description without injecting them", () => {
  expect(CreateCollectionBody.parse({ name: "Docs", items: [], audience: "restricted", description: "" })).toEqual({
    name: "Docs",
    items: [],
    audience: "restricted",
    description: "",
  });
  expect(CreateCollectionBody.parse({ name: "Docs", items: [], audience: "open", description: " Notes " })).toEqual({
    name: "Docs",
    items: [],
    audience: "open",
    description: "Notes",
  });
  expect(CreateCollectionBody.safeParse({ name: "Docs", items: [], audience: "workspace" }).success).toBe(false);
  expect(CreateCollectionBody.safeParse({ name: "Docs", items: [], audience: null }).success).toBe(false);
  expect(CreateCollectionBody.safeParse({ name: "Docs", items: [], description: null }).success).toBe(false);
  expect(CreateCollectionBody.safeParse({ name: "Docs", items: [], description: "x".repeat(2000) }).success).toBe(true);
  expect(CreateCollectionBody.safeParse({ name: "Docs", items: [], description: "x".repeat(2001) }).success).toBe(
    false,
  );
});
