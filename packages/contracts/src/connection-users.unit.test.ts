import { expect, it } from "vitest";
import { ConnectionUsersResponse } from "./connections.ts";

// #429: a Connection's Used by, as the API answers it.

const HANDBOOK = { id: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a7c1", name: "Handbook" };

// fails if: Used by takes a Collection without its public id or name, or one with more than those
it.each([
  { name: "a Collection with its id and name", collections: [HANDBOOK], ok: true },
  { name: "no Collection", collections: [], ok: true },
  { name: "a Collection without a name", collections: [{ id: HANDBOOK.id }], ok: false },
  {
    name: "a Collection by its internal id",
    collections: [{ ...HANDBOOK, id: "0199e5c2-7f3a-7b4c-8d5e-6f708192a7c1" }],
    ok: false,
  },
  { name: "a Collection with its items", collections: [{ ...HANDBOOK, items: [] }], ok: false },
])("Used by of a Connection takes $name: $ok", ({ collections, ok }) => {
  expect(ConnectionUsersResponse.safeParse({ collections }).success).toBe(ok);
});

// fails if: Used by passes without its list of Collections, or with more than it
it("Used by of a Connection needs its list of Collections, and nothing else", () => {
  expect(ConnectionUsersResponse.safeParse({}).success).toBe(false);
  expect(ConnectionUsersResponse.safeParse({ collections: [], total: 0 }).success).toBe(false);
});
