import { describe, expect, it } from "vitest";
import { CoreContract } from "./index.ts";

const workspace = "workspace_0199e5c2-7f3a-7b4c-8d5e-000000000001";
const dataSource = "datasource_0199e5c2-7f3a-7b4c-8d5e-000000000002";

describe("CoreContract.SearchRequest, generated from the Core's Rust types", () => {
  // fails if: the TypeScript side can build a search the Core refuses, without a filter or with one that allows nothing
  it.each([
    ["without a filter", { query: "pricing", top_k: 5 }],
    ["with no slice", { query: "pricing", top_k: 5, filter: { workspace_id: workspace, slices: [] } }],
    [
      "with a slice of no nodes",
      {
        query: "pricing",
        top_k: 5,
        filter: { workspace_id: workspace, slices: [{ data_source_id: dataSource, descends_from: [] }] },
      },
    ],
    [
      "with a room id where the workspace goes",
      { query: "pricing", top_k: 5, filter: { workspace_id: "room_0199e5c2-7f3a-7b4c-8d5e-000000000001", slices: [] } },
    ],
  ])("refuses a search %s", (_, body) => {
    expect(CoreContract.SearchRequest.safeParse(body).success).toBe(false);
  });

  // fails if: a search the Core accepts is refused on this side
  it("accepts a search inside a workspace and a slice that descends from a folder", () => {
    const body = {
      query: "pricing",
      top_k: 5,
      filter: { workspace_id: workspace, slices: [{ data_source_id: dataSource, descends_from: ["folder-f"] }] },
    };
    expect(CoreContract.SearchRequest.parse(body)).toEqual(body);
  });
});
