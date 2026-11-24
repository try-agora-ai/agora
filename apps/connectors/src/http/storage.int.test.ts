import { ConnectorsContract, toPublicId } from "@agora/contracts";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { closeDb, type Db } from "../db/db.ts";
import { CORE_TOKEN, removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { FakeUpsertLauncher } from "../testing/fake-launcher.ts";
import { createApp } from "./app.ts";

// #1319: what a workspace keeps in the Connectors, for the API's daily storage snapshot: the bytes of the files sent
// to the Library, by data source, without the removed ones, and the bytes of the attachments of messages. Only ids and
// numbers.

const API_TOKEN = "token-the-api-uses-on-the-connectors-0000";
const auth = { authorization: `Bearer ${API_TOKEN}` };
const workspaceA = "0199e5c2-0000-7000-8000-0000000000a1";
const workspaceB = "0199e5c2-0000-7000-8000-0000000000a2";
const connectionId = "connection_0199e5c2-0000-7000-8000-0000000000c1";
const dataSourceOne = "datasource_0199e5c2-0000-7000-8000-0000000000b1";
const dataSourceTwo = "datasource_0199e5c2-0000-7000-8000-0000000000b2";
const room = "room_0199e5c2-0000-7000-8000-0000000000e1";
const ana = "user_0199e5c2-0000-7000-8000-0000000000d1";

let bucket: Awaited<ReturnType<typeof testBucket>>;
let db: Db;
let core: FakeCore;
beforeAll(async () => {
  bucket = await testBucket();
});
beforeEach(async () => {
  db = testDb();
  core = await new FakeCore({ token: CORE_TOKEN }).start();
});
afterEach(async () => {
  await Promise.all([closeDb(db), core.close()]);
});
afterAll(() => removeTestBucket(bucket));

function appWith() {
  const deps = testDeps({ db, bucket, coreUrl: core.url, launcher: new FakeUpsertLauncher() });
  return createApp(deps, { apiToken: API_TOKEN });
}

type App = ReturnType<typeof appWith>;

async function sendFile(app: App, workspaceId: string, dataSourceId: string, body: string) {
  const form = new FormData();
  form.set(
    "metadata",
    JSON.stringify({
      workspace_id: toPublicId("workspace", workspaceId),
      connection_id: connectionId,
      data_source_id: dataSourceId,
      name: "Plan.md",
      kind: "md",
      uploaded_by: ana,
    }),
  );
  form.set("file", new Blob([body]), "upload");
  const response = await app.request("/v1/files", { method: "POST", headers: auth, body: form });
  expect(response.status).toBe(202);
  return ConnectorsContract.StoredFile.parse(await response.json()).file_id;
}

async function sendAttachment(app: App, workspaceId: string, body: string) {
  const form = new FormData();
  form.set(
    "metadata",
    JSON.stringify({
      workspace_id: toPublicId("workspace", workspaceId),
      room_id: room,
      name: "Notes.md",
      kind: "md",
      uploaded_by: ana,
    }),
  );
  form.set("file", new Blob([body]), "upload");
  const response = await app.request("/v1/attachments", { method: "POST", headers: auth, body: form });
  expect(response.status).toBe(201);
}

function usageRequest(workspaceId: string, fileIds?: string[], headers: Record<string, string> = auth) {
  return {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({
      workspace_id: toPublicId("workspace", workspaceId),
      ...(fileIds === undefined ? {} : { file_ids: fileIds }),
    }),
  };
}

async function readUsage(app: App, workspaceId: string, fileIds?: string[]) {
  const response = await app.request("/v1/storage", usageRequest(workspaceId, fileIds));
  expect(response.status).toBe(200);
  return ConnectorsContract.StorageUsageResponse.parse(await response.json());
}

// fails if: the sum leaves out a file or an attachment, counts a removed file, or mixes the data sources
it("the usage sums the files by data source, without the removed ones, and the attachments", async () => {
  const app = appWith();
  await sendFile(app, workspaceA, dataSourceOne, "1234567890");
  await sendFile(app, workspaceA, dataSourceOne, "12345");
  const removed = await sendFile(app, workspaceA, dataSourceOne, "removed, and longer than the others");
  await sendFile(app, workspaceA, dataSourceTwo, "123");
  await sendAttachment(app, workspaceA, "1234");
  await sendAttachment(app, workspaceA, "12345678");
  const removal = await app.request(`/v1/files/${removed}/remove`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ workspace_id: toPublicId("workspace", workspaceA) }),
  });
  expect(removal.status).toBe(200);

  expect(await readUsage(app, workspaceA)).toEqual({
    data_sources: [
      { data_source_id: dataSourceOne, files: 2, file_bytes: 15 },
      { data_source_id: dataSourceTwo, files: 1, file_bytes: 3 },
    ],
    attachments: { files: 2, bytes: 12 },
    files: [],
  });
});

// fails if: one workspace's usage counts another's files or attachments
it("the usage is the workspace's own", async () => {
  const app = appWith();
  await sendFile(app, workspaceA, dataSourceOne, "1234567890");
  await sendAttachment(app, workspaceA, "1234");
  await sendFile(app, workspaceB, dataSourceTwo, "12");

  expect(await readUsage(app, workspaceB)).toEqual({
    data_sources: [{ data_source_id: dataSourceTwo, files: 1, file_bytes: 2 }],
    attachments: { files: 0, bytes: 0 },
    files: [],
  });
});

// fails if: the usage answers without the API's token, or takes a query without a workspace
it("the usage needs the API's token and a workspace", async () => {
  const app = appWith();

  const missing = await app.request("/v1/storage", usageRequest(workspaceA, undefined, {}));
  const invalid = await app.request("/v1/storage", { ...usageRequest(workspaceA), body: "{}" });

  expect([missing.status, invalid.status]).toEqual([401, 400]);
});

// fails if: the bytes of a file chosen one by one leave out a file, give one removed or of another workspace
it("the usage gives the bytes of each file asked that is the workspace's and active", async () => {
  const app = appWith();
  const kept = await sendFile(app, workspaceA, dataSourceOne, "1234567890");
  const removed = await sendFile(app, workspaceA, dataSourceOne, "12345");
  const theirs = await sendFile(app, workspaceB, dataSourceOne, "123");
  await app.request(`/v1/files/${removed}/remove`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ workspace_id: toPublicId("workspace", workspaceA) }),
  });

  const usage = await readUsage(app, workspaceA, [kept, removed, theirs]);

  expect(usage.files).toEqual([{ file_id: kept, size_bytes: 10 }]);
});

// fails if: a workspace with more files chosen one by one than a fixed count (or than the database's parameters) loses
// its snapshot, instead of having each one summed
it("the usage gives the bytes of tens of thousands of files asked", async () => {
  const app = appWith();
  const kept = await sendFile(app, workspaceA, dataSourceOne, "1234567890");
  const unknown = Array.from(
    { length: 70_000 },
    (_, n) => `file_0199e5c2-0000-7000-8000-${n.toString(16).padStart(12, "0")}`,
  );

  const usage = await readUsage(app, workspaceA, [...unknown, kept]);

  expect(usage.files).toEqual([{ file_id: kept, size_bytes: 10 }]);
});
