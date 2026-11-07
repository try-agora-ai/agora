import { expect, it } from "vitest";
import { collectionFromConnection, connectionKindsText, connectionsOf, itemPath } from "./collections.ts";

// #739: New collection from a Connection, after choosing what it syncs.

const NOTION = { kind: "notion", name: "Notion" } as const;
const SOURCE = { id: "datasource_1", name: "Notion", kind: "notion" } as const;
const root = (id: string, title: string, selected = true) => ({
  id: `notion-0199e5c2-7f3a-7b4c-8d5e-6f708192a6${id}`,
  kind: "page" as const,
  title,
  selected,
});

// fails if: a root the Connection does not sync is picked, or the items leave its data source
it("picks the roots the Connection syncs under its data source, named after them", () => {
  expect(collectionFromConnection(NOTION, [root("c1", "Sales"), root("c2", "Drafts", false)], [SOURCE])).toEqual({
    name: "Notion · Sales",
    items: [
      {
        dataSourceId: "datasource_1",
        nodeId: "notion-0199e5c2-7f3a-7b4c-8d5e-6f708192a6c1",
        title: "Sales",
        nodeKind: "page",
      },
    ],
  });
});

// fails if: the name lists every root however many, or passes the 80 characters a Collection's name takes
it.each([
  [["Sales", "Support"], "Notion · Sales and Support"],
  [["Sales", "Support", "Legal"], "Notion · Sales and 2 more"],
  [[], "Notion"],
  [["x".repeat(90)], `Notion · ${"x".repeat(71)}`],
])("roots %j are named %s", (titles, name) => {
  const roots = titles.map((title, index) => root(`c${index}`, title));
  expect(collectionFromConnection(NOTION, roots, [SOURCE]).name).toBe(name);
});

// fails if: a data source of another kind or name, or one of two that match, is taken for the Connection's
it.each([
  ["of another kind", [{ ...SOURCE, kind: "google_drive" as const }]],
  ["of another name", [{ ...SOURCE, name: "Files" }]],
  ["two that match", [SOURCE, { ...SOURCE, id: "datasource_2" }]],
  ["none", []],
])("with data sources %s, nothing is picked and the name stays", (_, sources) => {
  expect(collectionFromConnection(NOTION, [root("c1", "Sales")], sources)).toEqual({
    name: "Notion · Sales",
    items: [],
  });
});

// fails if: a name cut at 80 characters ends in a space, which the API trims and then counts differently
it("a name cut at 80 characters does not end in a space", () => {
  const title = `${"x".repeat(70)} ${"y".repeat(20)}`;
  expect(collectionFromConnection(NOTION, [root("c1", title)], [SOURCE]).name).toBe(`Notion · ${"x".repeat(70)}`);
});

const FILE = {
  dataSourceId: "datasource_9",
  nodeId: "file_1",
  title: "Notes.md",
  nodeKind: "file",
  inCollectionFolder: true,
};
const PAGE = {
  dataSourceId: "datasource_1",
  nodeId: "page",
  title: "Roadmap",
  nodeKind: "page",
  inCollectionFolder: false,
};

// fails if: the files of a Collection's own folder say nothing of where they come from, or read as Files (#955)
it("names the files of a Collection's own folder Collection files, after the Connections", () => {
  expect(connectionsOf([FILE], null)).toBe("From Collection files");
  expect(connectionsOf([FILE, PAGE], [SOURCE])).toBe("From Notion and Collection files");
  expect(connectionsOf([PAGE], [SOURCE])).toBe("From Notion");
  expect(connectionsOf([PAGE], null)).toBeNull();
  expect(itemPath(FILE, null)).toBe("Collection files · File");
  expect(itemPath(FILE, [{ ...SOURCE, id: "datasource_9", name: "Files", kind: "upload" }])).toBe(
    "Collection files · File",
  );
  expect(itemPath(PAGE, [SOURCE])).toBe("Notion · Page");
  // A data source the person does not read names nothing, and only the item's own names it.
  const DRIVE = { id: "datasource_2", name: "Google Drive", kind: "google_drive" } as const;
  expect(itemPath(PAGE, [DRIVE])).toBe("Page");
  expect(itemPath(PAGE, [DRIVE, SOURCE])).toBe("Notion · Page");
  expect(connectionKindsText(["notion", "files", "collection_folder"])).toBe("Notion, Files and Collection files");
});
