import { describe, expect, it } from "vitest";
import { collectionsCovering } from "./search-labels.ts";

// #307, G2: the Collections of the Room that cover a chunk, by the same slices the search was asked with: a whole data
// source, or the nodes chosen in it, which the chunk's document descends from (`parents`, itself first).

const items = [
  { collectionId: "col-a", dataSourceId: "ds-notion", nodeId: null },
  { collectionId: "col-b", dataSourceId: "ds-notion", nodeId: "page-roadmap" },
  { collectionId: "col-c", dataSourceId: "ds-drive", nodeId: "folder-sales" },
  { collectionId: "col-c", dataSourceId: "ds-drive", nodeId: "folder-legal" },
  { collectionId: "col-d", dataSourceId: "ds-drive", nodeId: "doc-contract" },
];

describe("collectionsCovering", () => {
  // fails if: a chunk is labelled by a Collection that does not cover it, or loses one that does
  it.each([
    {
      case: "a whole data source covers any of its documents",
      dataSourceId: "ds-notion",
      parents: ["page-x"],
      expected: ["col-a"],
    },
    {
      case: "a node covers the documents under it",
      dataSourceId: "ds-notion",
      parents: ["page-q3", "page-roadmap"],
      expected: ["col-a", "col-b"],
    },
    {
      case: "a node covers the document it is",
      dataSourceId: "ds-drive",
      parents: ["doc-contract", "folder-legal"],
      expected: ["col-c", "col-d"],
    },
    {
      case: "a Collection with two nodes is named once",
      dataSourceId: "ds-drive",
      parents: ["doc-x", "folder-sales", "folder-legal"],
      expected: ["col-c"],
    },
    {
      case: "a document outside every node is not covered",
      dataSourceId: "ds-drive",
      parents: ["doc-payroll", "folder-hr"],
      expected: [],
    },
    {
      case: "a node of another data source does not cover it",
      dataSourceId: "ds-files",
      parents: ["folder-sales"],
      expected: [],
    },
    {
      case: "a data source no Collection has is not covered",
      dataSourceId: "ds-hr",
      parents: ["doc-payroll"],
      expected: [],
    },
  ])("$case", ({ dataSourceId, parents, expected }) => {
    expect(collectionsCovering({ dataSourceId, parents }, items)).toEqual(expected);
  });
});
