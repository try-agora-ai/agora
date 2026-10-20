import { expect, it } from "vitest";
import { childParents, databaseNodeId, pageNodeId, parentOf, rootsAmong } from "./parents.ts";

// #251: the node ids of Notion in the Core, the parents of a node up to its root, and which objects are roots.

const PAGE = "0f3c1e2a-1111-4c1a-9a1e-000000000001";
const DATABASE = "0f3c1e2a-2222-4c1a-9a1e-000000000002";

// fails if: the same page gets two node ids (with and without dashes, in capitals), or a database the id of a page
it("a page and a database get Dust's node ids, the same with or without dashes", () => {
  expect(pageNodeId(PAGE)).toBe(`notion-${PAGE}`);
  expect(pageNodeId(PAGE.replace(/-/g, "").toUpperCase())).toBe(`notion-${PAGE}`);
  expect(databaseNodeId(DATABASE)).toBe(`notion-database-${DATABASE}`);
});

// fails if: a parent of Notion is read as another kind, or a row's parent is not its database
it.each([
  { parent: { type: "workspace" } as const, want: { kind: "workspace" } },
  { parent: { type: "page_id", page_id: PAGE } as const, want: { kind: "page", nodeId: `notion-${PAGE}` } },
  {
    parent: { type: "data_source_id", data_source_id: "ds-1", database_id: DATABASE } as const,
    want: { kind: "database", nodeId: `notion-database-${DATABASE}` },
  },
  {
    parent: { type: "database_id", database_id: DATABASE } as const,
    want: { kind: "database", nodeId: `notion-database-${DATABASE}` },
  },
  { parent: { type: "block_id", block_id: "block-1" } as const, want: { kind: "block", blockId: "block-1" } },
  { parent: { type: "other" } as const, want: { kind: "unknown" } },
])("a parent of type $parent.type is read as $want.kind", ({ parent, want }) => {
  expect(parentOf(parent)).toEqual(want);
});

// fails if: the parents do not start with the node itself and go up to the root, or grow past the Core's 64
it("the parents of a node are the node and then its parent's parents, up to the Core's limit of 64", () => {
  expect(childParents("notion-row", ["notion-database-tasks", "notion-handbook"])).toEqual([
    "notion-row",
    "notion-database-tasks",
    "notion-handbook",
  ]);
  const deep = Array.from({ length: 64 }, (_, index) => `notion-${index}`);
  expect(childParents("notion-too-deep", deep)).toBeUndefined();
  expect(childParents("notion-last", deep.slice(1))).toHaveLength(64);
});

// fails if: a node found under itself gets parents, so a sync that puts a moved page back on its work list (#252) goes
// round the loop until the Core's limit
it("a node found under itself has no parents: the sync does not go down a loop", () => {
  expect(childParents("notion-holidays", ["notion-regional", "notion-holidays", "notion-handbook"])).toBeUndefined();
});

// fails if: an object under another the integration sees is listed as a root, or one whose parent it does not see is
// not
it("a root is an object at the workspace's top, or under something the integration does not see", () => {
  const roots = rootsAmong([
    { nodeId: "notion-handbook", kind: "page", title: "Handbook", parent: { kind: "workspace" } },
    { nodeId: "notion-holidays", kind: "page", title: "Holidays", parent: { kind: "page", nodeId: "notion-handbook" } },
    {
      nodeId: "notion-database-tasks",
      kind: "database",
      title: "Tasks",
      parent: { kind: "page", nodeId: "notion-handbook" },
    },
    { nodeId: "notion-row", kind: "page", title: "Row", parent: { kind: "database", nodeId: "notion-database-tasks" } },
    {
      nodeId: "notion-shared",
      kind: "page",
      title: "Shared alone",
      parent: { kind: "page", nodeId: "notion-private" },
    },
    { nodeId: "notion-orphan", kind: "page", title: "Orphan", parent: { kind: "unknown" } },
    { nodeId: "notion-database-crm", kind: "database", title: "CRM", parent: { kind: "workspace" } },
  ]);

  expect(roots).toEqual([
    { nodeId: "notion-database-crm", kind: "database", title: "CRM" },
    { nodeId: "notion-handbook", kind: "page", title: "Handbook" },
    { nodeId: "notion-orphan", kind: "page", title: "Orphan" },
    { nodeId: "notion-shared", kind: "page", title: "Shared alone" },
  ]);
});
