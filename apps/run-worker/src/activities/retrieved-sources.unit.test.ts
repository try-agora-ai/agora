import { describe, expect, it } from "vitest";
import { isRetrievedSources } from "./retrieved-sources.ts";

const plan = {
  ref: "k3x",
  sourceKind: "notion",
  title: "Launch plan",
  sourceUrl: "https://www.notion.so/acme/launch-plan",
  fileId: null,
  snippet: "We ship on Friday.",
  documentId: "page-launch-plan",
  dataSourceId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
};
const file = {
  ...plan,
  ref: "f1",
  sourceKind: "file",
  sourceUrl: null,
  fileId: "0199e5c2-7f3a-7b4c-8d5e-0000000000f1",
};

describe("isRetrievedSources", () => {
  // fails if: a source missing a field the type promises passes as one, and the post or the check reads undefined
  it.each([
    ["a source with only its ref and its text", [{ ref: "r", snippet: "text" }]],
    ["a source without its title", [{ ...plan, title: undefined }]],
    ["a source of an unknown kind", [{ ...plan, sourceKind: "slack" }]],
    ["a source with no address nor file", [{ ...plan, sourceUrl: undefined }]],
    ["a source whose file is a number", [{ ...file, fileId: 7 }]],
    ["a source without its document", [{ ...plan, documentId: undefined }]],
    ["a source without its data source", [{ ...plan, dataSourceId: undefined }]],
    ["a list with one good source and one null", [plan, null]],
    ["a source whose Collections are not a list", [{ ...plan, collectionIds: "col-a" }]],
    ["a source whose Collections hold a number", [{ ...plan, collectionIds: ["col-a", 7] }]],
    ["something other than a list", plan],
  ])("refuses %s", (_case, value) => {
    expect(isRetrievedSources(value)).toBe(false);
  });

  // fails if: the sources `postReply` takes, of a document or of a file sent, or none, are refused
  it.each([
    ["a source of a document", [plan]],
    ["a source of a file sent", [file]],
    ["a source labelled with its Collections (#307)", [{ ...plan, collectionIds: ["col-a", "col-b"] }]],
    ["no source", []],
  ])("takes %s", (_case, value) => {
    expect(isRetrievedSources(value)).toBe(true);
  });
});
