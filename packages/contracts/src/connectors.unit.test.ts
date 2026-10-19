import { expect, it } from "vitest";
import { ConnectorsContract } from "./connectors.ts";

const metadata = {
  workspace_id: "workspace_0199e5c2-0000-7000-8000-0000000000a1",
  connection_id: "connection_0199e5c2-0000-7000-8000-0000000000c1",
  data_source_id: "datasource_0199e5c2-0000-7000-8000-0000000000b1",
  name: "Plan.md",
  kind: "md",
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
  };

  expect(ConnectorsContract.StoredFile.parse(file).status).toBe(status);
  expect(ConnectorsContract.StoredFile.safeParse({ ...file, status: "removed" }).success).toBe(false);
});
