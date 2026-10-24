import { expect, it } from "vitest";
import { SelectConnectionRootsBody } from "./connections.ts";
import { ConnectorsContract } from "./connectors.ts";

const metadata = {
  workspace_id: "workspace_0199e5c2-0000-7000-8000-0000000000a1",
  connection_id: "connection_0199e5c2-0000-7000-8000-0000000000c1",
  data_source_id: "datasource_0199e5c2-0000-7000-8000-0000000000b1",
  name: "Plan.md",
  kind: "md",
  uploaded_by: "user_0199e5c2-0000-7000-8000-0000000000d1",
};

const problemsOf = (value: unknown) => {
  const parsed = ConnectorsContract.FileMetadata.safeParse(value);
  return parsed.success ? null : parsed.error.issues.map((issue) => issue.path.join("."));
};

// fails if: the metadata of a file the API hands over accepts what the Connectors cannot store or index (#246)
it.each([
  { name: "a Markdown file", input: metadata, want: null },
  { name: "a text file", input: { ...metadata, name: "notes.txt", kind: "txt" }, want: null },
  { name: "a PDF", input: { ...metadata, name: "deck.pdf", kind: "pdf" }, want: null },
  { name: "a kind outside the list", input: { ...metadata, kind: "png" }, want: ["kind"] },
  { name: "an empty name", input: { ...metadata, name: "" }, want: ["name"] },
  { name: "a name of 256 characters", input: { ...metadata, name: `${"a".repeat(253)}.md` }, want: ["name"] },
  {
    name: "a bare connection id",
    input: { ...metadata, connection_id: "0199e5c2-0000-7000-8000-0000000000c1" },
    want: ["connection_id"],
  },
  { name: "a field the contract does not know", input: { ...metadata, text: "body" }, want: [""] },
  // #298: who sent it is the API's authenticated person, never left out.
  { name: "no one who sent it", input: { ...metadata, uploaded_by: undefined }, want: ["uploaded_by"] },
])("the metadata of an uploaded file: $name", ({ input, want }) => {
  expect(problemsOf(input)).toEqual(want);
});

// fails if: a stored file is listed without its state, or with a state the list does not show (#246)
it.each(["queued", "indexed", "truncated", "failed"])("a stored file can be %s", (status) => {
  const file = {
    file_id: "file_0199e5c2-0000-7000-8000-0000000000f1",
    name: "Plan.md",
    kind: "md",
    size_bytes: 12,
    status,
    text_bytes: null,
    failure_code: null,
    created_at: "2026-10-18T12:00:00.000Z",
    uploaded_by: null,
  };

  expect(ConnectorsContract.StoredFile.parse(file).status).toBe(status);
  expect(ConnectorsContract.StoredFile.safeParse({ ...file, status: "removed" }).success).toBe(false);
});

// fails if: a selection of the API or of the Connectors is capped at a number of roots the issue does not set (#251)
it("a selection of thousands of roots passes both the API's body and the Connectors' request", () => {
  const rootIds = Array.from(
    { length: 7_000 },
    (_, index) => `notion-1a2b3c4d-7000-4000-8000-${String(index).padStart(12, "0")}`,
  );

  const api = SelectConnectionRootsBody.safeParse({ rootIds });
  const connectors = ConnectorsContract.SelectionRequest.safeParse({
    workspace_id: metadata.workspace_id,
    connection_id: metadata.connection_id,
    root_ids: rootIds,
  });

  expect([api.success, connectors.success]).toEqual([true, true]);
});

// fails if: a folder or a shared drive of Google Drive cannot be selected, or an id that is no node of a source can (#253)
it.each([
  { name: "a folder of Google Drive", id: "gdrive-1Handbook0000000000000000folder", want: true },
  { name: "a shared drive", id: "gdrive-0AEngineering000000Uk9PVA", want: true },
  { name: "a Drive id with a dash and an underscore", id: "gdrive-1a_B-c", want: true },
  { name: "a Drive id with a quote", id: "gdrive-1abc' or '1'='1", want: false },
  { name: "an empty Drive id", id: "gdrive-", want: false },
  { name: "a page of Notion", id: "notion-1a2b3c4d-0001-4000-8000-000000000001", want: true },
  { name: "another source", id: "dropbox-1abc", want: false },
])("a root of a selection: $name", ({ id, want }) => {
  const api = SelectConnectionRootsBody.safeParse({ rootIds: [id] });
  const connectors = ConnectorsContract.SelectionRequest.safeParse({
    workspace_id: metadata.workspace_id,
    connection_id: metadata.connection_id,
    root_ids: [id],
  });

  expect([api.success, connectors.success]).toEqual([want, want]);
});

// fails if: the Connectors cannot hold the connector of a Google Drive Connection (#253)
it("a connector of Google Drive is a connector the Connectors take", () => {
  const request = ConnectorsContract.ConnectorRequest.safeParse({
    workspace_id: metadata.workspace_id,
    connection_id: metadata.connection_id,
    provider: "google_drive",
    data_source_id: metadata.data_source_id,
    credential_id: "credential_0199e5c2-0000-7000-8000-0000000000e1",
  });

  expect(request.success).toBe(true);
});
