import { ConnectorsContract, toPublicId } from "@agora/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { closeDb, type Db } from "../db/db.ts";
import type { Deps } from "../deps.ts";
import type { NotionApi } from "../ports/notion-api.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import { selectConnectorRoots } from "../sync/connector-selection.ts";
import { ensureConnector } from "../sync/connectors.ts";
import { syncNotionBatch } from "../sync/notion-sync.ts";
import { removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { FakeUpsertLauncher } from "../testing/fake-launcher.ts";
import { ACME, FakeNotion } from "../testing/fake-notion.ts";
import { FakeVault } from "../testing/fake-vault.ts";
import { sendUpsert } from "../upserts/upserts.ts";
import { createApp } from "./app.ts";

// #316: an Owner removed a file or a whole Connection; the API asks the Connectors to take it out of the Core. A file
// leaves the Core by a versioned removal (#288); a Connection's connector stops, and its data source leaves the Core.

const API_TOKEN = "token-the-api-uses-on-the-connectors-0000";
const auth = { authorization: `Bearer ${API_TOKEN}`, "content-type": "application/json" };
const NOTION_TOKEN = "secret_notion-token-of-the-removal-tests";
const workspaceA = "0199e5c2-0000-7000-8000-0000000000a1";
const workspaceB = "0199e5c2-0000-7000-8000-0000000000a2";
const filesConnection = "0199e5c2-0000-7000-8000-0000000000c1";
const notionConnection = "0199e5c2-0000-7000-8000-0000000000c2";
const filesDataSource = "0199e5c2-0000-7000-8000-0000000000b1";
const notionDataSource = "0199e5c2-0000-7000-8000-0000000000b2";
const credentialId = "0199e5c2-0000-7000-8000-0000000000e1";
const ana = "0199e5c2-0000-7000-8000-0000000000d1";

let bucket: Awaited<ReturnType<typeof testBucket>>;
let db: Db;
let core: FakeCore;
let notion: FakeNotion;
let vault: FakeVault;
beforeAll(async () => {
  bucket = await testBucket();
});
beforeEach(async () => {
  db = testDb();
  core = await new FakeCore({ token: "token-of-the-connectors-at-the-core-0000" }).start();
  notion = await new FakeNotion({ token: NOTION_TOKEN, pageSize: 2 }).start();
  vault = await new FakeVault().start();
  vault.keep({
    workspaceId: toPublicId("workspace", workspaceA),
    credentialId: toPublicId("credential", credentialId),
    accessToken: NOTION_TOKEN,
    status: "active",
  });
  return async () => {
    await Promise.all([core.close(), notion.close(), vault.close()]);
    await closeDb(db);
  };
});
afterAll(() => removeTestBucket(bucket));

/** The Connectors with the fake Core, Notion and vault; `wrap` puts a hook in front of Notion's API. */
function service(options: { wrap?: (api: NotionApi) => NotionApi } = {}) {
  const syncs: SyncWorkflowInput[] = [];
  const logs: string[] = [];
  const launcher = new FakeUpsertLauncher();
  const resumed: string[] = [];
  const base = testDeps({
    db,
    bucket,
    coreUrl: core.url,
    vaultUrl: vault.url,
    notionUrl: notion.url,
    launcher,
    syncLauncher: {
      launch: async (input) => {
        syncs.push(input);
      },
      close: () => Promise.resolve(),
    },
    // #316: a removal wakes the sync it took, here only recorded.
    syncResumer: {
      resume: async ({ syncId }) => {
        resumed.push(syncId);
      },
    },
    logs,
  });
  const wrap = options.wrap;
  const deps: Deps = wrap === undefined ? base : { ...base, notion: (token, check) => wrap(base.notion(token, check)) };
  return { deps, app: createApp(deps, { apiToken: API_TOKEN }), syncs, resumed, logs, launcher };
}

type Service = ReturnType<typeof service>;

/** Sends a file and takes its upsert to the fake Core; returns its public id. */
async function sentFile({ deps, app, launcher }: Service, name: string, workspaceId = workspaceA) {
  const form = new FormData();
  form.set(
    "metadata",
    JSON.stringify({
      workspace_id: toPublicId("workspace", workspaceId),
      connection_id: toPublicId("connection", filesConnection),
      data_source_id: toPublicId("dataSource", filesDataSource),
      name,
      kind: "md",
      uploaded_by: toPublicId("user", ana),
    }),
  );
  form.set("file", new Blob([`# ${name}\nThe offsite is in Lisbon.`]), "upload");
  const sent = await app.request("/v1/files", {
    method: "POST",
    headers: { authorization: auth.authorization },
    body: form,
  });
  const stored = ConnectorsContract.StoredFile.parse(await sent.json());
  const upsert = launcher.launched.at(-1);
  if (!upsert) throw new Error("The file went on no queue");
  expect(await sendUpsert(deps, { workspaceId, upsertId: upsert.upsertId, attempt: 1 })).toMatchObject({ ok: true });
  return stored.file_id;
}

const removeFile = (app: ReturnType<typeof createApp>, fileId: string, workspaceId = workspaceA) =>
  app.request(`/v1/files/${fileId}/remove`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ workspace_id: toPublicId("workspace", workspaceId) }),
  });

const removeConnection = (
  app: ReturnType<typeof createApp>,
  connectionId: string,
  dataSourceId: string,
  workspaceId = workspaceA,
) =>
  app.request("/v1/connections/remove", {
    method: "POST",
    headers: auth,
    body: JSON.stringify({
      workspace_id: toPublicId("workspace", workspaceId),
      connection_id: toPublicId("connection", connectionId),
      data_source_id: toPublicId("dataSource", dataSourceId),
    }),
  });

const listed = async (app: ReturnType<typeof createApp>, workspaceId = workspaceA) =>
  ConnectorsContract.FileListResponse.parse(
    await (
      await app.request(
        `/v1/files?workspace_id=${toPublicId("workspace", workspaceId)}&connection_id=${toPublicId("connection", filesConnection)}`,
        { headers: auth },
      )
    ).json(),
  ).files.map((file) => file.name);

// fails if: a removed file stays in the Core, in the list or at its address, or a second removal fails or says it
// removed it again
it("a removed file leaves the Core, the list and its address, and removing it again changes nothing", async () => {
  const files = service();
  const { app } = files;
  const plan = await sentFile(files, "Plan.md");
  await sentFile(files, "Notes.md");

  const first = await removeFile(app, plan);
  const second = await removeFile(app, plan);
  const url = await app.request(`/v1/files/${plan}/url?workspace_id=${toPublicId("workspace", workspaceA)}`, {
    headers: auth,
  });

  expect([first.status, ConnectorsContract.RemovalResponse.parse(await first.json())]).toEqual([
    200,
    { removed: true },
  ]);
  expect([second.status, ConnectorsContract.RemovalResponse.parse(await second.json())]).toEqual([
    200,
    { removed: false },
  ]);
  expect(core.removed).toEqual([plan]);
  expect(core.search("offsite").map((document) => document.document_id)).toEqual([expect.not.stringMatching(plan)]);
  expect(await listed(app)).toEqual(["Notes.md"]);
  expect(url.status).toBe(404);
});

// fails if: another workspace removes a file that is not its own, or learns it exists
it("a file of another workspace is not found, and stays", async () => {
  const files = service();
  const { app } = files;
  const plan = await sentFile(files, "Plan.md");

  const foreign = await removeFile(app, plan, workspaceB);

  expect(foreign.status).toBe(404);
  expect(core.removed).toEqual([]);
  expect(await listed(app)).toEqual(["Plan.md"]);
});

// fails if: the file is marked removed while the Core still has it, so the Owner cannot see it to try again
it("with the Core down, the file stays listed and the removal answers unavailable", async () => {
  const files = service();
  const { app } = files;
  const plan = await sentFile(files, "Plan.md");
  core.failNext(1);

  const failed = await removeFile(app, plan);
  const listedAfterFailure = await listed(app);
  const again = await removeFile(app, plan);

  expect(failed.status).toBe(503);
  expect(listedAfterFailure).toEqual(["Plan.md"]);
  expect(again.status).toBe(200);
  expect(core.removed).toEqual([plan]);
});

/** A Notion connector of workspace A whose Owner selected Handbook; returns its sync. */
async function syncingNotion(deps: Deps, syncs: SyncWorkflowInput[]): Promise<SyncWorkflowInput> {
  await ensureConnector(deps, {
    workspaceId: workspaceA,
    connectorId: notionConnection,
    provider: "notion",
    dataSourceId: notionDataSource,
    credentialId,
  });
  const selected = await selectConnectorRoots(deps, {
    workspaceId: workspaceA,
    connectorId: notionConnection,
    rootIds: [`notion-${ACME.handbook}`],
  });
  expect(selected.ok).toBe(true);
  const sync = syncs.at(-1);
  if (sync === undefined) throw new Error("The selection started no sync");
  return sync;
}

// fails if: a removed Connection's sync reads Notion again, at its next batch or at the next page of the batch under
// way, or its data source stays in the Core
it("a removed Connection stops its sync, even in the middle of a batch, and its data source leaves the Core", async () => {
  // The objects Notion was asked for during the second batch, and the calls after the removal answered.
  let secondBatch = false;
  const readInTheBatch = new Set<string>();
  let callsAfterTheRemoval = 0;
  let removal: Response | undefined;
  // The Owner removes the Connection while the second batch reads its first node, with more nodes after it.
  const touch = async (id: string) => {
    if (removal !== undefined) callsAfterTheRemoval++;
    if (!secondBatch) return;
    readInTheBatch.add(id);
    removal ??= await removeConnection(app, notionConnection, notionDataSource);
  };
  const { deps, app, syncs, resumed, logs } = service({
    wrap: (api) => ({
      ...api,
      page: async (pageId) => {
        await touch(pageId);
        return api.page(pageId);
      },
      database: async (databaseId) => {
        await touch(databaseId);
        return api.database(databaseId);
      },
    }),
  });
  const sync = await syncingNotion(deps, syncs);

  const first = await syncNotionBatch(deps, sync);
  secondBatch = true;
  const batch = await syncNotionBatch(deps, sync);
  const callsAfterTheBatch = callsAfterTheRemoval;
  const next = await syncNotionBatch(deps, sync);
  const syncState = await app.request(
    `/v1/connectors/sync?workspace_id=${toPublicId("workspace", workspaceA)}&connection_id=${toPublicId("connection", notionConnection)}`,
    { headers: auth },
  );
  const again = await removeConnection(app, notionConnection, notionDataSource);

  expect(first).toEqual({ ok: true, value: "more" });
  expect(removal?.status).toBe(200);
  expect(batch).toEqual({ ok: true, value: "superseded" });
  expect(readInTheBatch.size).toBe(1);
  expect(next).toEqual({ ok: true, value: "superseded" });
  expect(callsAfterTheRemoval).toBe(callsAfterTheBatch);
  expect(core.kept).toEqual([]);
  expect(core.removedDataSources).toEqual([toPublicId("dataSource", notionDataSource)]);
  // The sync the removal took is woken once: the repeated removal has none left to wake.
  expect(resumed).toEqual([sync.syncId]);
  expect(syncState.status).toBe(404);
  expect([again.status, ConnectorsContract.RemovalResponse.parse(await again.json())]).toEqual([
    200,
    { removed: false },
  ]);
  // ADR-0014: ids and the outcome; no title of a page.
  const lines = logs.filter((line) => line.includes("connection removed"));
  expect(lines.length).toBe(2);
  expect(lines.join("\n")).not.toContain("Handbook");
});

// fails if: the files of a removed Connection of the files stay listed
it("removing the Connection of the files takes its files out of the list", async () => {
  const files = service();
  const { app } = files;
  await sentFile(files, "Plan.md");

  const removed = await removeConnection(app, filesConnection, filesDataSource);

  expect(removed.status).toBe(200);
  expect(await listed(app)).toEqual([]);
  expect(core.removedDataSources).toEqual([toPublicId("dataSource", filesDataSource)]);
});

// fails if: the Core down leaves the removal of the Connection answered as done, or its repetition does not finish it
it("with the Core down, the removal of a Connection answers unavailable, and its repetition finishes it", async () => {
  const { app } = service();
  core.failNext(1);

  const failed = await removeConnection(app, notionConnection, notionDataSource);
  const again = await removeConnection(app, notionConnection, notionDataSource);

  expect(failed.status).toBe(503);
  expect(again.status).toBe(200);
  expect(core.removedDataSources).toEqual([toPublicId("dataSource", notionDataSource)]);
});
