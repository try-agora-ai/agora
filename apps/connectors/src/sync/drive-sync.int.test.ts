import { ConnectorsContract, toPublicId } from "@agora/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { z } from "zod";
import { closeDb, type Db } from "../db/db.ts";
import type { Deps } from "../deps.ts";
import { createApp } from "../http/app.ts";
import type { DriveApi } from "../ports/drive-api.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import type { UpsertWorkflowInput } from "../ports/upsert-launcher.ts";
import { CORE_TOKEN, removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { ACME_DRIVE, FakeDrive } from "../testing/fake-drive.ts";
import { FakeVault } from "../testing/fake-vault.ts";
import { getDocumentUpsert, recoverUpsertLaunches, sendUpsert } from "../upserts/upserts.ts";
import { selectConnectorRoots } from "./connector-selection.ts";
import { ensureConnector, readConnectorSync } from "./connectors.ts";
import { syncDriveBatch } from "./drive-sync.ts";

// #253: the batches of Google Drive's sync, called one by one as the workflow calls them, so a test puts a newer
// selection, a failed launch or a long wait exactly where it wants. The same cases the review of #283 found in
// Notion's sync.

const DRIVE_TOKEN = "ya29.drive-token-of-the-sync-tests";
const API_TOKEN = "token-the-api-uses-on-the-connectors-0000";
const workspaceId = "0199e5c2-0000-7000-8000-0000000000a1";
const connectorId = "0199e5c2-0000-7000-8000-0000000000c2";
const credentialId = "0199e5c2-0000-7000-8000-0000000000e2";
const dataSourceId = "0199e5c2-0000-7000-8000-0000000000b2";

const node = (id: string) => `gdrive-${id}`;
const handbook = node(ACME_DRIVE.handbook);

let bucket: Awaited<ReturnType<typeof testBucket>>;
let db: Db;
let core: FakeCore;
let drive: FakeDrive;
let vault: FakeVault;
beforeAll(async () => {
  bucket = await testBucket();
});
beforeEach(async () => {
  db = testDb();
  core = await new FakeCore({ token: CORE_TOKEN, readsFiles: true }).start();
  drive = await new FakeDrive({ token: DRIVE_TOKEN }).start();
  vault = await new FakeVault().start();
  vault.keep({
    workspaceId: toPublicId("workspace", workspaceId),
    credentialId: toPublicId("credential", credentialId),
    accessToken: DRIVE_TOKEN,
    status: "active",
  });
  return async () => {
    await Promise.all([core.close(), drive.close(), vault.close()]);
    await closeDb(db);
  };
});
afterAll(() => removeTestBucket(bucket));

/**
 * The Connectors with the fake Drive, Core and vault. The upserts are only kept (the queue's workflow never runs);
 * `launch` decides each launch, and `wrap` puts a hook in front of Drive's API.
 */
async function service(
  options: {
    launch?: (input: UpsertWorkflowInput) => Promise<void>;
    wrap?: (api: DriveApi) => DriveApi;
    inlineWaitMs?: number;
    onWait?: () => Promise<void>;
  } = {},
) {
  const syncs: SyncWorkflowInput[] = [];
  const driveWaits: number[] = [];
  const base = testDeps({
    db,
    bucket,
    coreUrl: core.url,
    vaultUrl: vault.url,
    driveUrl: drive.url,
    launcher: {
      launch: async (input) => {
        await options.launch?.(input);
      },
      close: () => Promise.resolve(),
    },
    syncLauncher: {
      launch: async ({ provider: _, ...input }) => {
        syncs.push(input);
      },
      close: () => Promise.resolve(),
    },
    // #316: a removal wakes the sync it took; no workflow runs here.
    syncResumer: { resume: () => Promise.resolve() },
    driveWaits,
    ...(options.onWait === undefined ? {} : { onDriveWait: options.onWait }),
    ...(options.inlineWaitMs === undefined ? {} : { driveInlineWaitMs: options.inlineWaitMs }),
  });
  const wrap = options.wrap;
  const deps: Deps = wrap === undefined ? base : { ...base, drive: (token, check) => wrap(base.drive(token, check)) };
  await ensureConnector(deps, { workspaceId, connectorId, provider: "google_drive", dataSourceId, credentialId });
  return { deps, syncs, driveWaits };
}

/** The Owner selects `rootIds`; returns the sync it started. */
async function select(deps: Deps, syncs: SyncWorkflowInput[], rootIds: string[]): Promise<SyncWorkflowInput> {
  const selected = await selectConnectorRoots(deps, { workspaceId, connectorId, rootIds });
  expect(selected.ok).toBe(true);
  const sync = syncs.at(-1);
  if (sync === undefined) throw new Error("The selection started no sync");
  return sync;
}

/** Runs the sync's batches until one is not `more`, as the workflow does; returns that one. */
async function drain(deps: Deps, sync: SyncWorkflowInput) {
  for (;;) {
    const taken = await syncDriveBatch(deps, sync);
    if (!taken.ok || taken.value !== "more") return taken;
  }
}

/** The status of the last upsert of a document on the queue, or undefined when it never went on it. */
const upsertOf = async (deps: Deps, documentId: string) =>
  (await getDocumentUpsert(deps, { workspaceId, dataSourceId: toPublicId("dataSource", dataSourceId), documentId }))
    ?.status;

/** Every document of the Handbook the sync reads: the folders and the supported files. */
const HANDBOOK_DOCUMENTS = [
  ACME_DRIVE.handbook,
  ACME_DRIVE.vacation,
  ACME_DRIVE.holidays,
  ACME_DRIVE.parking,
  ACME_DRIVE.calendar,
  ACME_DRIVE.offices,
  ACME_DRIVE.benefits,
  ACME_DRIVE.contract,
  ACME_DRIVE.onboarding,
  ACME_DRIVE.desks,
  ACME_DRIVE.offsite,
].map(node);

// fails if: a batch of an older sync, still reading when the Owner selected again, writes over the newer sync's work
// list, so a file under the root is left on the older sync's list and never reaches the queue
it("a newer selection made while an older batch lists a subfolder still puts every file under the root on the queue", async () => {
  let newer: SyncWorkflowInput | undefined;
  const { deps, syncs } = await service({
    wrap: (api) => ({
      ...api,
      children: async (folderId, driveId, pageToken) => {
        if (folderId === ACME_DRIVE.holidays && newer === undefined) {
          // The Owner selects Handbook again, and the newer sync takes its first batch, while this list is under way.
          newer = await select(deps, syncs, [handbook]);
          expect(await syncDriveBatch(deps, newer)).toEqual({ ok: true, value: "more" });
        }
        return api.children(folderId, driveId, pageToken);
      },
    }),
  });
  const older = await select(deps, syncs, [handbook]);
  expect(await syncDriveBatch(deps, older)).toEqual({ ok: true, value: "more" });

  expect(await syncDriveBatch(deps, older)).toEqual({ ok: true, value: "superseded" });
  if (newer === undefined) throw new Error("The older batch never listed Holidays");
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });

  expect(await Promise.all(HANDBOOK_DOCUMENTS.map((id) => upsertOf(deps, id)))).toEqual(
    HANDBOOK_DOCUMENTS.map(() => "queued"),
  );
});

/** How many transactions of this worker's database Postgres shows waiting on a lock. */
async function lockWaiters(): Promise<number> {
  // Through the pool: inside a transaction pg_stat_activity is a snapshot that never changes.
  const { rows } = await db.$client.query<{ n: number }>(
    `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return rows[0]?.n ?? 0;
}

/** Waits until `operation` finished or Postgres shows `waiters` transactions waiting on a lock; says which came first. */
async function finishedBeforeWaiters(operation: Promise<unknown>, waiters: number): Promise<boolean> {
  let finished = false;
  const settle = () => {
    finished = true;
  };
  // Observed, not awaited: a rejection reaches whoever awaits `operation`.
  operation.then(settle, settle);
  await expect
    .poll(async () => finished || (await lockWaiters()) >= waiters, { timeout: 5_000, interval: 10 })
    .toBe(true);
  return finished;
}

// fails if: the batch's check of its sync's ownership holds nothing, so a newer selection commits between that check and
// the batch's writes, and the older sync writes its work list after a newer one took the connector
it("a newer selection waits for an older batch that checked it owns the sync to end its writes", async () => {
  const { deps, syncs } = await service();
  const older = await select(deps, syncs, [handbook]);
  expect(await syncDriveBatch(deps, older)).toEqual({ ok: true, value: "more" });

  // The barrier: a connection of the test holds Holidays' node, so the older batch stops at its write, past the check.
  const holder = await db.$client.connect();
  let raced: { batch: Promise<unknown>; selection: Promise<SyncWorkflowInput>; selectionFirst: boolean };
  try {
    await holder.query("begin");
    await holder.query(
      "select id from drive_node where workspace_id = $1 and connector_id = $2 and node_id = $3 for update",
      [workspaceId, connectorId, node(ACME_DRIVE.holidays)],
    );
    const batch = syncDriveBatch(deps, older);
    expect(await finishedBeforeWaiters(batch, 1)).toBe(false);
    const selection = select(deps, syncs, [handbook]);
    raced = { batch, selection, selectionFirst: await finishedBeforeWaiters(selection, 2) };
  } finally {
    await holder.query("commit");
    holder.release();
  }
  await raced.batch;
  const newer = await raced.selection;

  expect(raced.selectionFirst).toBe(false);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  expect(await Promise.all(HANDBOOK_DOCUMENTS.map((id) => upsertOf(deps, id)))).toEqual(
    HANDBOOK_DOCUMENTS.map(() => "queued"),
  );
});

// fails if: a file whose upsert's launch failed is never launched, so its document never reaches the Core (#325: the
// sync goes on, and the recovery launches the upsert again)
it("a launch of an upsert that fails does not stop the sync, and the recovery launches the file's upsert", async () => {
  let refusals = 1;
  const { deps, syncs } = await service({
    launch: async () => {
      if (refusals-- > 0) throw new Error("Temporal refused the launch");
    },
  });
  const sync = await select(deps, syncs, [handbook]);

  expect(await drain(deps, sync)).toEqual({ ok: true, value: "done" });
  expect(await recoverUpsertLaunches({ ...deps, clock: { now: () => new Date(Date.now() + 60_000) } })).toEqual({
    launched: 1,
    uncertain: 0,
  });

  expect(await upsertOf(deps, handbook)).toBe("queued");
  expect(await upsertOf(deps, node(ACME_DRIVE.vacation))).toBe("queued");
  expect(await readConnectorSync(deps, { workspaceId, connectorId })).toMatchObject({ failed: 0 });
});

// fails if: a Retry-After longer than what an activity waits is dropped, so the sync calls Google again before it
it("a 429 that asks for 121 seconds hands the wait to the workflow, and the batch after it goes on", async () => {
  const { deps, syncs, driveWaits } = await service();
  const sync = await select(deps, syncs, [handbook]);
  drive.rateLimitNext(1, { retryAfterSeconds: 121 });

  expect(await syncDriveBatch(deps, sync)).toEqual({ ok: true, value: { waitMs: 121_000 } });
  expect(driveWaits).toEqual([]);
  expect(await drain(deps, sync)).toEqual({ ok: true, value: "done" });
  expect(await upsertOf(deps, handbook)).toBe("queued");
});

// fails if: refusals of quota without a Retry-After are retried at once, or forever inside the activity
it("five 403s of quota without a wait are slept 1, 2, 4 and 8 seconds, and the sixth goes to the workflow as 16", async () => {
  const { deps, syncs, driveWaits } = await service();
  const sync = await select(deps, syncs, [handbook]);
  drive.rateLimitNext(5, { status: 403 });

  expect(await syncDriveBatch(deps, sync)).toEqual({ ok: true, value: { waitMs: 16_000 } });
  expect(driveWaits).toEqual([1_000, 2_000, 4_000, 8_000]);
});

// fails if: a folder listed past its first page of results loses the files of the pages after it
it("a folder of 2,500 files is listed to its last page, and every file goes on the work list", async () => {
  const bulk = "1BulkFolder000000000000000000folder";
  drive.addFolder({ id: bulk, name: "Bulk", parentId: ACME_DRIVE.handbook });
  const docs = Array.from({ length: 2_500 }, (_, index) => `1BulkDoc${String(index).padStart(6, "0")}`);
  for (const id of docs) drive.addDoc({ id, name: id, parentId: bulk, markdown: `Doc ${id}` });
  const listed: (string | undefined)[] = [];
  const { deps, syncs } = await service({
    wrap: (api) => ({
      ...api,
      children: async (folderId, driveId, pageToken) => {
        if (folderId === bulk) listed.push(pageToken);
        return api.children(folderId, driveId, pageToken);
      },
    }),
  });
  const sync = await select(deps, syncs, [handbook]);
  // Handbook and then Bulk, which joined the list after Handbook's own files.
  for (let batch = 0; batch < 2; batch++) expect((await syncDriveBatch(deps, sync)).ok).toBe(true);

  expect(listed).toEqual([undefined, "1000", "2000"]);
  const pending = await db.$client.query<{ n: number }>(
    "select count(*)::int as n from drive_node where workspace_id = $1 and node_id like 'gdrive-1BulkDoc%'",
    [workspaceId],
  );
  expect(pending.rows[0]?.n).toBe(2_500);
});

// fails if: the rows of a Sheet past 50,000 across its tabs are read, or the Sheet is not marked cut
it("a Sheet past 50,000 rows across its tabs is read up to them and counted as cut", async () => {
  const sheet = "1BigSheet00000000000000000sheet";
  const rows = (count: number, tab: string) => [
    ["Row", "Tab"],
    ...Array.from({ length: count }, (_, index) => [`r${index + 1}`, tab]),
  ];
  drive.addSheet({
    id: sheet,
    name: "Big",
    parentId: ACME_DRIVE.handbook,
    tabs: { First: rows(30_000, "first"), Second: rows(20_001, "second") },
  });
  const { deps, syncs } = await service();
  const sync = await select(deps, syncs, [handbook]);

  expect(await drain(deps, sync)).toEqual({ ok: true, value: "done" });

  const tables = core.extracted.filter((call) => call.kind === "csv").map((call) => call.bytes.toString("utf8"));
  const big = tables.filter((csv) => csv.startsWith("Row,Tab\n"));
  expect(big.map((csv) => csv.trimEnd().split("\n").length - 1)).toEqual([30_000, 20_000]);
  expect(big[1]?.trimEnd().split("\n").at(-1)).toBe("r20000,second");
  const counts = await db.$client.query<{ text_cut: boolean }>(
    "select text_cut from drive_node where workspace_id = $1 and node_id = $2",
    [workspaceId, node(sheet)],
  );
  expect(counts.rows).toEqual([{ text_cut: true }]);
});

// fails if: a file gone from Drive between the listing of its folder and its read stops the sync, or is not counted
it("a file gone from Drive after its folder was listed is counted as failed, and the sync goes on", async () => {
  const { deps, syncs } = await service({
    wrap: (api) => ({
      ...api,
      file: async (fileId) => (fileId === ACME_DRIVE.parking ? api.file("1Gone") : api.file(fileId)),
    }),
  });
  const sync = await select(deps, syncs, [handbook]);

  expect(await drain(deps, sync)).toEqual({ ok: true, value: "done" });

  const failed = await db.$client.query<{ failure_code: string }>(
    "select failure_code from drive_node where workspace_id = $1 and status = 'failed'",
    [workspaceId],
  );
  expect(failed.rows).toEqual([{ failure_code: "drive_not_found" }]);
  expect(await upsertOf(deps, node(ACME_DRIVE.vacation))).toBe("queued");
});

/** The cut or the skipped documents of a connector, page after page, through the API's route (#298). */
async function documentsOf(deps: Deps, list: "cut" | "skipped", options: { workspace?: string; limit?: number } = {}) {
  const app = createApp(deps, { apiToken: API_TOKEN });
  const pages: z.infer<typeof ConnectorsContract.DocumentListResponse>[] = [];
  let after: string | null = null;
  do {
    const query = new URLSearchParams({
      workspace_id: toPublicId("workspace", options.workspace ?? workspaceId),
      connection_id: toPublicId("connection", connectorId),
      list,
      limit: String(options.limit ?? 50),
      ...(after === null ? {} : { after }),
    });
    const res = await app.request(`/v1/connectors/documents?${query}`, {
      headers: { authorization: `Bearer ${API_TOKEN}` },
    });
    if (res.status !== 200) return { status: res.status, pages };
    const page = ConnectorsContract.DocumentListResponse.parse(await res.json());
    pages.push(page);
    after = page.next_cursor;
  } while (after !== null);
  return { status: 200, pages };
}

// fails if: the Connection's page cannot list the files skipped with their name and reason, or the documents cut, page
// by page; or another workspace reads them (#298)
it("the skipped files are listed with their name and reason and the cut ones by node, page by page, in their workspace only", async () => {
  drive.addSheet({
    id: "1BigSheet00000000000000000sheet",
    name: "Big",
    parentId: ACME_DRIVE.handbook,
    tabs: { Only: [["Row"], ...Array.from({ length: 50_001 }, (_, index) => [`r${index + 1}`])] },
  });
  const launched: UpsertWorkflowInput[] = [];
  const { deps, syncs } = await service({ launch: async (input) => void launched.push(input) });
  const sync = await select(deps, syncs, [handbook]);
  expect(await drain(deps, sync)).toEqual({ ok: true, value: "done" });
  for (const upsert of launched) await sendUpsert(deps, { ...upsert, attempt: 1 });

  const skipped = await documentsOf(deps, "skipped", { limit: 3 });
  const cut = await documentsOf(deps, "cut");
  const other = await documentsOf(deps, "skipped", { workspace: "0199e5c2-0000-7000-8000-0000000000a2" });

  expect(skipped.pages.map((page) => page.documents.length)).toEqual([3, 1]);
  const holidays = node(ACME_DRIVE.holidays);
  expect(
    skipped.pages
      .flatMap((page) => page.documents)
      .sort((a, b) => a.node_id.localeCompare(b.node_id))
      .map(({ node_id, name, reason, parent_id }) => [node_id, name, reason, parent_id]),
  ).toEqual([
    [node(ACME_DRIVE.allHands), "all-hands.m4a", "unsupported_type", holidays],
    [node(ACME_DRIVE.deploy), "deploy.py", "unsupported_type", holidays],
    [node(ACME_DRIVE.scan), "Scanned archive.pdf", "too_large", holidays],
    [node(ACME_DRIVE.photo), "team.png", "unsupported_type", handbook],
  ]);
  expect(cut.pages.flatMap((page) => page.documents)).toEqual([
    { node_id: node("1BigSheet00000000000000000sheet"), kind: "file", parent_id: handbook, name: null, reason: "cut" },
  ]);
  expect(other.status).toBe(404);
});

// fails if: a batch of a Connection removed between two of its nodes reads Drive for the next one, or the next batch
// reads it
it("a Connection removed during a batch reads nothing more of Drive (#316)", async () => {
  let secondBatch = false;
  const readInTheBatch = new Set<string>();
  let removal: Response | undefined;
  let callsAfterTheRemoval = 0;
  const touch = (id: string) => {
    if (removal !== undefined) callsAfterTheRemoval++;
    if (secondBatch) readInTheBatch.add(id);
  };
  const { deps, syncs } = await service({
    // The Owner removes the Connection once the batch put its first document on the queue, with more nodes after it.
    launch: async () => {
      if (!secondBatch || removal !== undefined) return;
      removal = await createApp(deps, { apiToken: API_TOKEN }).request("/v1/connections/remove", {
        method: "POST",
        headers: { authorization: `Bearer ${API_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          workspace_id: toPublicId("workspace", workspaceId),
          connection_id: toPublicId("connection", connectorId),
          data_source_id: toPublicId("dataSource", dataSourceId),
        }),
      });
    },
    wrap: (api) => ({
      ...api,
      file: async (fileId) => {
        touch(fileId);
        return api.file(fileId);
      },
      children: async (folderId, driveId, pageToken) => {
        touch(folderId);
        return api.children(folderId, driveId, pageToken);
      },
      exportText: async (fileId, mimeType) => {
        touch(fileId);
        return api.exportText(fileId, mimeType);
      },
      download: async (fileId) => {
        touch(fileId);
        return api.download(fileId);
      },
    }),
  });
  const sync = await select(deps, syncs, [handbook]);

  const first = await syncDriveBatch(deps, sync);
  secondBatch = true;
  const batch = await syncDriveBatch(deps, sync);
  const callsAfterTheBatch = callsAfterTheRemoval;
  const next = await syncDriveBatch(deps, sync);

  expect(first).toEqual({ ok: true, value: "more" });
  expect(removal?.status).toBe(200);
  expect(batch).toEqual({ ok: true, value: "superseded" });
  expect(readInTheBatch.size).toBe(1);
  expect(next).toEqual({ ok: true, value: "superseded" });
  expect(callsAfterTheRemoval).toBe(callsAfterTheBatch);
  expect(core.removedDataSources).toEqual([toPublicId("dataSource", dataSourceId)]);
});

// fails if: the read of a folder goes on asking Drive for its children after the removal of its Connection answered
it("a Connection removed while a folder is read asks Drive for nothing more once the removal answered (#316)", async () => {
  let removal: Response | undefined;
  let callsAtTheRemoval = 0;
  const { deps, syncs } = await service({
    wrap: (api) => ({
      ...api,
      // The Owner removes the Connection once Drive gave the folder, before its children are listed.
      file: async (fileId) => {
        const file = await api.file(fileId);
        if (removal === undefined) {
          removal = await createApp(deps, { apiToken: API_TOKEN }).request("/v1/connections/remove", {
            method: "POST",
            headers: { authorization: `Bearer ${API_TOKEN}`, "content-type": "application/json" },
            body: JSON.stringify({
              workspace_id: toPublicId("workspace", workspaceId),
              connection_id: toPublicId("connection", connectorId),
              data_source_id: toPublicId("dataSource", dataSourceId),
            }),
          });
          callsAtTheRemoval = drive.calls.length;
        }
        return file;
      },
    }),
  });
  const sync = await select(deps, syncs, [handbook]);

  const batch = await syncDriveBatch(deps, sync);

  expect(removal?.status).toBe(200);
  expect(batch).toEqual({ ok: true, value: "superseded" });
  expect(drive.calls.slice(callsAtTheRemoval)).toEqual([]);
});

// fails if: the client's own retry after a 429 calls Drive again once the removal of its Connection answered
it("a Connection removed while Drive's client waits out a 429 asks Drive for nothing more once the removal answered (#316)", async () => {
  let removal: Response | undefined;
  let callsAtTheRemoval = 0;
  const { deps, syncs } = await service({
    // The Owner removes the Connection while the client sleeps the wait Google asked, before it calls again.
    onWait: async () => {
      if (removal !== undefined) return;
      removal = await createApp(deps, { apiToken: API_TOKEN }).request("/v1/connections/remove", {
        method: "POST",
        headers: { authorization: `Bearer ${API_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({
          workspace_id: toPublicId("workspace", workspaceId),
          connection_id: toPublicId("connection", connectorId),
          data_source_id: toPublicId("dataSource", dataSourceId),
        }),
      });
      callsAtTheRemoval = drive.calls.length;
    },
  });
  const sync = await select(deps, syncs, [handbook]);
  drive.rateLimitNext(1);

  const batch = await syncDriveBatch(deps, sync);

  expect(removal?.status).toBe(200);
  expect(batch).toEqual({ ok: true, value: "superseded" });
  expect(drive.calls.slice(callsAtTheRemoval)).toEqual([]);
});

// fails if: the client follows a redirect of Google's to the next request once the removal of its Connection answered
it("a Connection removed while a download is under way does not follow Google's redirect once the removal answered (#316)", async () => {
  const { deps, syncs } = await service();
  const sync = await select(deps, syncs, [handbook]);
  drive.holdDownloadOf(ACME_DRIVE.parking);

  const batches = drain(deps, sync);
  await expect.poll(() => drive.holdingDownload, { timeout: 5_000, interval: 10 }).toBe(true);
  const removal = await createApp(deps, { apiToken: API_TOKEN }).request("/v1/connections/remove", {
    method: "POST",
    headers: { authorization: `Bearer ${API_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({
      workspace_id: toPublicId("workspace", workspaceId),
      connection_id: toPublicId("connection", connectorId),
      data_source_id: toPublicId("dataSource", dataSourceId),
    }),
  });
  const callsAtTheRemoval = drive.calls.length;
  drive.redirectHeldDownload();
  const batch = await batches;

  expect(removal.status).toBe(200);
  expect(batch).toEqual({ ok: true, value: "superseded" });
  expect(drive.calls.slice(callsAtTheRemoval)).toEqual([]);
});
