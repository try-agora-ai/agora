import { ConnectorsContract, toPublicId } from "@agora/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { closeDb, type Db } from "../db/db.ts";
import { removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeUpsertLauncher } from "../testing/fake-launcher.ts";
import { createApp } from "./app.ts";

// #246: the API hands a file sent to the Library to the Connectors, which store it, record it and queue its upsert.

const API_TOKEN = "token-the-api-uses-on-the-connectors-0000";
const auth = { authorization: `Bearer ${API_TOKEN}` };
const workspaceA = "0199e5c2-0000-7000-8000-0000000000a1";
const workspaceB = "0199e5c2-0000-7000-8000-0000000000a2";
const connectionId = "connection_0199e5c2-0000-7000-8000-0000000000c1";
const dataSourceId = "datasource_0199e5c2-0000-7000-8000-0000000000b1";

let bucket: Awaited<ReturnType<typeof testBucket>>;
let db: Db;
beforeAll(async () => {
  bucket = await testBucket();
});
beforeEach(() => {
  db = testDb();
  return () => closeDb(db);
});
afterAll(() => removeTestBucket(bucket));

function appWith() {
  const launcher = new FakeUpsertLauncher();
  // The Core is never reached here: the routes stop at the queue's door.
  const deps = testDeps({ db, bucket, coreUrl: "http://127.0.0.1:9", launcher });
  return { app: createApp(deps, { apiToken: API_TOKEN }), launcher, deps };
}

function upload(
  file: { name: string; kind: "md" | "txt"; body: string | Uint8Array<ArrayBuffer> },
  options: { workspaceId?: string; headers?: Record<string, string> } = {},
) {
  const form = new FormData();
  const metadata = {
    workspace_id: toPublicId("workspace", options.workspaceId ?? workspaceA),
    connection_id: connectionId,
    data_source_id: dataSourceId,
    name: file.name,
    kind: file.kind,
  };
  form.set("metadata", JSON.stringify(metadata));
  form.set("file", new Blob([file.body]), "upload");
  return { method: "POST", headers: options.headers ?? auth, body: form };
}

const listOf = (workspaceId: string) =>
  `/v1/files?workspace_id=${toPublicId("workspace", workspaceId)}&connection_id=${connectionId}`;

// fails if: the file is not stored, not queued, or not listed with its state; or another workspace lists it
it("a file sent is stored, put on the queue and listed as queued, in its workspace only", async () => {
  const { app, launcher, deps } = appWith();

  const sent = await app.request("/v1/files", upload({ name: "Plan.md", kind: "md", body: "# Plan\nFriday." }));
  expect(sent.status).toBe(202);
  const stored = ConnectorsContract.StoredFile.parse(await sent.json());
  const listed = ConnectorsContract.FileListResponse.parse(
    await (await app.request(listOf(workspaceA), { headers: auth })).json(),
  );
  const other = ConnectorsContract.FileListResponse.parse(
    await (await app.request(listOf(workspaceB), { headers: auth })).json(),
  );

  expect({ name: stored.name, kind: stored.kind, size: stored.size_bytes, status: stored.status }).toEqual({
    name: "Plan.md",
    kind: "md",
    size: 14,
    status: "queued",
  });
  expect(launcher.launched.map((input) => input.workspaceId)).toEqual([workspaceA]);
  const fileId = stored.file_id.slice("file_".length);
  expect(await deps.blobs.get(`files/${workspaceA}/${fileId}`)).toBe("# Plan\nFriday.");
  expect(listed.files.map((file) => [file.file_id, file.status])).toEqual([[stored.file_id, "queued"]]);
  expect(other.files).toEqual([]);
});

// fails if: a file that is not UTF-8 text, or metadata outside the contract, reaches the queue
it.each([
  ["bytes that are not UTF-8", { name: "notes.txt", kind: "txt" as const, body: new Uint8Array([0xff, 0xfe, 0x00]) }],
  ["a name of 256 characters", { name: `${"a".repeat(252)}.txt`, kind: "txt" as const, body: "text" }],
])("a file with %s is refused, and nothing is queued", async (_case, file) => {
  const { app, launcher } = appWith();

  const sent = await app.request("/v1/files", upload(file));
  expect({ status: sent.status, body: await sent.json() }).toMatchObject({
    status: 400,
    body: { code: "invalid_request" },
  });
  const listed = ConnectorsContract.FileListResponse.parse(
    await (await app.request(listOf(workspaceA), { headers: auth })).json(),
  );

  expect(launcher.launched).toEqual([]);
  expect(listed.files).toEqual([]);
});

// fails if: the file routes answer a caller without the API's token
it("the file routes refuse a caller without the token, and nothing is queued", async () => {
  const { app, launcher } = appWith();

  const sent = await app.request("/v1/files", upload({ name: "Plan.md", kind: "md", body: "x" }, { headers: {} }));
  const listed = await app.request(listOf(workspaceA));

  expect([sent.status, listed.status]).toEqual([401, 401]);
  expect(launcher.launched).toEqual([]);
});
