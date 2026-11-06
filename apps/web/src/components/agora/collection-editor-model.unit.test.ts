import type { CollectionResponse, DataSourceListResponse } from "@agora/contracts";
import { expect, it } from "vitest";
import {
  CollectionForm,
  collectionChanges,
  collectionItemKey,
  collectionItemSource,
  collectionItems,
} from "./collection-editor-model.ts";

const original: CollectionResponse = {
  id: "collection_1",
  name: "Docs",
  items: [{ dataSourceId: "source_1", nodeId: null, title: "Files", nodeKind: null }],
  createdAt: "2026-10-05T10:00:00.000Z",
  canManage: true,
};
const body = { name: "Docs", description: "", items: [{ dataSourceId: "source_1" }] };
// fails if: unchanged metadata or items are written again, including the legacy absent description
it("does not write unchanged metadata or content", () => {
  expect(collectionChanges(original, body)).toEqual({ rename: null, items: null });
  expect(collectionChanges({ ...original, description: "Notes" }, { ...body, description: "Notes" })).toEqual({
    rename: null,
    items: null,
  });
});
// fails if: a name-only edit sends a description or a description-only edit is omitted
it("plans name and description changes independently", () => {
  expect(collectionChanges(original, { ...body, name: "Sales" })).toEqual({
    rename: { name: "Sales", description: undefined },
    items: null,
  });
  expect(collectionChanges(original, { ...body, description: "Notes" })).toEqual({
    rename: { name: "Docs", description: "Notes" },
    items: null,
  });
  expect(collectionChanges({ ...original, description: "Notes" }, body)).toEqual({
    rename: { name: "Docs", description: "" },
    items: null,
  });
});
// fails if: content writes are skipped for an Owner/legacy answer or attempted for a maintainer
it("plans changed content only for its content manager", () => {
  expect(collectionChanges(original, { ...body, items: [] })).toEqual({ rename: null, items: [] });
  expect(
    collectionChanges(
      { ...original, canManageContent: true },
      { ...body, items: [{ dataSourceId: "source_1", nodeId: "page" }] },
    ),
  ).toEqual({ rename: null, items: [{ dataSourceId: "source_1", nodeId: "page" }] });
  expect(collectionChanges({ ...original, canManageContent: false }, { ...body, items: [] })).toEqual({
    rename: null,
    items: null,
  });
});
// fails if: whole-source items send a node or a selected node loses its id
it("keeps whole sources distinct from nodes", () => {
  expect(
    collectionItems([
      { dataSourceId: "source_1", nodeId: null },
      { dataSourceId: "source_2", nodeId: "page" },
    ]),
  ).toEqual([{ dataSourceId: "source_1" }, { dataSourceId: "source_2", nodeId: "page" }]);
  expect(collectionItems([])).toEqual([]);
  expect(collectionItemKey({ dataSourceId: "source_1", nodeId: null })).toBe("source_1/");
  expect(collectionItemKey({ dataSourceId: "source_2", nodeId: "page" })).toBe("source_2/page");
});
// fails if: an item's icon is chosen from another source, or a missing source throws instead of using its node kind
it("finds only the selected item's source kind", () => {
  const sources: DataSourceListResponse["dataSources"] = [
    { id: "one", name: "Drive", kind: "google_drive" },
    { id: "two", name: "Notion", kind: "notion" },
  ];
  expect(collectionItemSource(sources, "one")).toBe("google_drive");
  expect(collectionItemSource(sources, "two")).toBe("notion");
  expect(collectionItemSource(sources, "absent")).toBeUndefined();
  expect(collectionItemSource(null, "one")).toBeUndefined();
});

// fails if: the local form accepts the optional fields of the shared legacy request
it("requires an explicit audience and description locally while accepting empty description", () => {
  expect(CollectionForm.safeParse({ name: "Docs", items: [] }).success).toBe(false);
  expect(CollectionForm.safeParse({ name: "Docs", items: [], audience: "open" }).success).toBe(false);
  expect(CollectionForm.safeParse({ name: "Docs", items: [], description: "" }).success).toBe(false);
  expect(CollectionForm.parse({ name: " Docs ", items: [], audience: "open", description: "" })).toEqual({
    name: "Docs",
    items: [],
    audience: "open",
    description: "",
  });
});

// fails if: any invalid initial audience can pass validation before a real choice is made
it.each(["", "Stryker was here!"])("rejects the invalid audience %s before submission", (audience) => {
  expect(CollectionForm.safeParse({ name: "Docs", description: "", audience, items: [] }).success).toBe(false);
});
