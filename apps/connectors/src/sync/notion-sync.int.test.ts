import { toPublicId } from "@agora/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { closeDb, type Db } from "../db/db.ts";
import type { Deps } from "../deps.ts";
import { createApp } from "../http/app.ts";
import type { NotionApi } from "../ports/notion-api.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import type { UpsertWorkflowInput } from "../ports/upsert-launcher.ts";
import { CORE_TOKEN, removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { ACME, FakeNotion } from "../testing/fake-notion.ts";
import { FakeVault } from "../testing/fake-vault.ts";
import { getDocumentUpsert, recoverUpsertLaunches } from "../upserts/upserts.ts";
import { selectConnectorRoots } from "./connector-selection.ts";
import { ensureConnector, readConnectorSync } from "./connectors.ts";
import { syncNotionBatch } from "./notion-sync.ts";

// #251: the sync's batches, called one by one as the workflow calls them, so a test puts a newer selection, a failed
// launch or a 429 exactly where it wants.

const NOTION_TOKEN = "secret_notion-token-of-the-sync-tests";
const API_TOKEN = "token-the-api-uses-on-the-connectors-0000";
const workspaceId = "0199e5c2-0000-7000-8000-0000000000a1";
const connectorId = "0199e5c2-0000-7000-8000-0000000000c1";
const credentialId = "0199e5c2-0000-7000-8000-0000000000e1";
const dataSourceId = "0199e5c2-0000-7000-8000-0000000000b1";
const CRM_TABLE = "1a2b3c4d-0d52-4000-8000-000000000d52";

const node = (id: string) => `notion-${id}`;
const databaseNode = (id: string) => `notion-database-${id}`;

let bucket: Awaited<ReturnType<typeof testBucket>>;
let db: Db;
let notion: FakeNotion;
let vault: FakeVault;
beforeAll(async () => {
  bucket = await testBucket();
});
beforeEach(async () => {
  db = testDb();
  notion = await new FakeNotion({ token: NOTION_TOKEN, pageSize: 2 }).start();
  vault = await new FakeVault().start();
  vault.keep({
    workspaceId: toPublicId("workspace", workspaceId),
    credentialId: toPublicId("credential", credentialId),
    accessToken: NOTION_TOKEN,
    status: "active",
  });
  return async () => {
    await Promise.all([notion.close(), vault.close()]);
    await closeDb(db);
  };
});
afterAll(() => removeTestBucket(bucket));

/**
 * The Connectors with the fake Notion and vault. The upserts are only kept (no Core is reached); `launch` decides each
 * launch, and `wrap` puts a hook in front of Notion's API.
 */
async function service(
  options: {
    launch?: (input: UpsertWorkflowInput) => Promise<void>;
    wrap?: (api: NotionApi) => NotionApi;
    coreUrl?: string;
    onWait?: () => Promise<void>;
  } = {},
) {
  const syncs: SyncWorkflowInput[] = [];
  const upserts: UpsertWorkflowInput[] = [];
  const notionWaits: number[] = [];
  const base = testDeps({
    db,
    bucket,
    coreUrl: options.coreUrl ?? "http://127.0.0.1:9",
    vaultUrl: vault.url,
    notionUrl: notion.url,
    launcher: {
      launch: async (input) => {
        await options.launch?.(input);
        upserts.push(input);
      },
      close: () => Promise.resolve(),
    },
    syncLauncher: {
      launch: async (input) => {
        syncs.push(input);
      },
      close: () => Promise.resolve(),
    },
    // #316: a removal wakes the sync it took; no workflow runs here.
    syncResumer: { resume: () => Promise.resolve() },
    notionWaits,
    ...(options.onWait === undefined ? {} : { onNotionWait: options.onWait }),
  });
  const wrap = options.wrap;
  const deps: Deps = wrap === undefined ? base : { ...base, notion: (token, check) => wrap(base.notion(token, check)) };
  await ensureConnector(deps, {
    workspaceId,
    connectorId,
    provider: "notion",
    dataSourceId,
    credentialId,
  });
  return { deps, syncs, upserts, notionWaits };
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
    const taken = await syncNotionBatch(deps, sync);
    if (!taken.ok || taken.value !== "more") return taken;
  }
}

/** The status of the last upsert of a document on the queue, or undefined when it never went on it. */
const upsertOf = async (deps: Deps, documentId: string) =>
  (
    await getDocumentUpsert(deps, {
      workspaceId,
      dataSourceId: toPublicId("dataSource", dataSourceId),
      documentId,
    })
  )?.status;

// fails if: a batch of an older sync, still reading when the Owner selected again, writes over the newer sync's work
// list, so a page under the root is left on the older sync's list and never reaches the queue
it("a newer selection made while an older batch reads a subpage still puts every page under the root on the queue", async () => {
  let newer: SyncWorkflowInput | undefined;
  const { deps, syncs } = await service({
    wrap: (api) => ({
      ...api,
      page: async (pageId) => {
        if (pageId === ACME.holidays && newer === undefined) {
          // The Owner selects Handbook again, and the newer sync takes its first batch, while this read is under way.
          newer = await select(deps, syncs, [node(ACME.handbook)]);
          expect(await syncNotionBatch(deps, newer)).toEqual({ ok: true, value: "more" });
        }
        return api.page(pageId);
      },
    }),
  });
  const older = await select(deps, syncs, [node(ACME.handbook)]);
  expect(await syncNotionBatch(deps, older)).toEqual({ ok: true, value: "more" });

  expect(await syncNotionBatch(deps, older)).toEqual({ ok: true, value: "superseded" });
  if (newer === undefined) throw new Error("The older batch never read Holidays");
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });

  const documents = [ACME.handbook, ACME.holidays, ACME.regional, ACME.beta, ACME.designer].map(node);
  expect(await Promise.all([...documents, databaseNode(ACME.tasks)].map((id) => upsertOf(deps, id)))).toEqual([
    "queued",
    "queued",
    "queued",
    "queued",
    "queued",
    "queued",
  ]);
});

// fails if: the read of a page goes on asking Notion for its blocks after the removal of its Connection answered
it("a Connection removed while a page is read asks Notion for nothing more once the removal answered (#316)", async () => {
  const core = await new FakeCore({ token: CORE_TOKEN }).start();
  let removal: Response | undefined;
  let callsAtTheRemoval = 0;
  const { deps, syncs } = await service({
    coreUrl: core.url,
    wrap: (api) => ({
      ...api,
      // The Owner removes the Connection once Notion gave the page, before its blocks are read.
      page: async (pageId) => {
        const page = await api.page(pageId);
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
          callsAtTheRemoval = notion.calls.length;
        }
        return page;
      },
    }),
  });
  const sync = await select(deps, syncs, [node(ACME.handbook)]);

  const batch = await syncNotionBatch(deps, sync).finally(() => core.close());

  expect(removal?.status).toBe(200);
  expect(batch).toEqual({ ok: true, value: "superseded" });
  expect(notion.calls.slice(callsAtTheRemoval)).toEqual([]);
  expect(await upsertOf(deps, node(ACME.handbook))).toBeUndefined();
});

// fails if: the client's own retry after a 429 calls Notion again once the removal of its Connection answered
it("a Connection removed while Notion's client waits out a 429 asks Notion for nothing more once the removal answered (#316)", async () => {
  const core = await new FakeCore({ token: CORE_TOKEN }).start();
  let removal: Response | undefined;
  let callsAtTheRemoval = 0;
  const { deps, syncs } = await service({
    coreUrl: core.url,
    // The Owner removes the Connection while the client sleeps the wait Notion asked, before it calls again.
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
      callsAtTheRemoval = notion.calls.length;
    },
  });
  const sync = await select(deps, syncs, [node(ACME.handbook)]);
  notion.rateLimitNext(1);

  const batch = await syncNotionBatch(deps, sync).finally(() => core.close());

  expect(removal?.status).toBe(200);
  expect(batch).toEqual({ ok: true, value: "superseded" });
  expect(notion.calls.slice(callsAtTheRemoval)).toEqual([]);
  expect(await upsertOf(deps, node(ACME.handbook))).toBeUndefined();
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
  const older = await select(deps, syncs, [node(ACME.handbook)]);
  expect(await syncNotionBatch(deps, older)).toEqual({ ok: true, value: "more" });

  // The barrier: a connection of the test holds Holidays' node, so the older batch stops at its write, past the check.
  const holder = await db.$client.connect();
  let raced: { batch: Promise<unknown>; selection: Promise<SyncWorkflowInput>; selectionFirst: boolean };
  try {
    await holder.query("begin");
    await holder.query(
      "select id from notion_node where workspace_id = $1 and connector_id = $2 and node_id = $3 for update",
      [workspaceId, connectorId, node(ACME.holidays)],
    );
    const batch = syncNotionBatch(deps, older);
    expect(await finishedBeforeWaiters(batch, 1)).toBe(false);
    const selection = select(deps, syncs, [node(ACME.handbook)]);
    raced = { batch, selection, selectionFirst: await finishedBeforeWaiters(selection, 2) };
  } finally {
    await holder.query("commit");
    holder.release();
  }
  await raced.batch;
  const newer = await raced.selection;

  expect(raced.selectionFirst).toBe(false);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  const documents = [ACME.handbook, ACME.holidays, ACME.regional, ACME.beta, ACME.designer].map(node);
  expect(await Promise.all([...documents, databaseNode(ACME.tasks)].map((id) => upsertOf(deps, id)))).toEqual([
    "queued",
    "queued",
    "queued",
    "queued",
    "queued",
    "queued",
  ]);
});

// fails if: a page whose upsert's launch failed is never launched, so its document never reaches the Core (#325: the
// sync goes on, and the recovery launches the upsert again)
it("a launch of an upsert that fails does not stop the sync, and the recovery launches the page's upsert", async () => {
  let refusals = 1;
  const { deps, syncs, upserts } = await service({
    launch: async () => {
      if (refusals-- > 0) throw new Error("Temporal refused the launch");
    },
  });
  const sync = await select(deps, syncs, [node(ACME.handbook)]);

  expect(await drain(deps, sync)).toEqual({ ok: true, value: "done" });
  const launchedBySync = upserts.length;
  const recovered = await recoverUpsertLaunches({ ...deps, clock: { now: () => new Date(Date.now() + 60_000) } });

  expect(recovered).toEqual({ launched: 1, uncertain: 0 });
  expect(upserts).toHaveLength(launchedBySync + 1);
  expect(await upsertOf(deps, node(ACME.handbook))).toBe("queued");
  expect(await readConnectorSync(deps, { workspaceId, connectorId })).toMatchObject({ failed: 0 });
});

// fails if: a Retry-After longer than what an activity waits is dropped, so the sync calls Notion again before it
it("a 429 that asks for 121 seconds hands the wait to the workflow, and the batch after it goes on", async () => {
  const { deps, syncs, notionWaits } = await service();
  const sync = await select(deps, syncs, [node(ACME.handbook)]);
  notion.rateLimitNext(1, 121);

  expect(await syncNotionBatch(deps, sync)).toEqual({ ok: true, value: { waitMs: 121_000 } });
  expect(notionWaits).toEqual([]);
  expect(await drain(deps, sync)).toEqual({ ok: true, value: "done" });
  expect(await upsertOf(deps, node(ACME.handbook))).toBe("queued");
});

// fails if: a query of a table Notion cut at its limit of results is read as complete, leaving rows out
it("a table whose query Notion cuts at its limit is read whole, by windows of the rows' creation time", async () => {
  const { deps, syncs } = await service();
  const rows = ["1a2b3c4d-0021", "1a2b3c4d-0022", "1a2b3c4d-0023", "1a2b3c4d-0024"].map(
    (prefix) => `${prefix}-4000-8000-000000000021`,
  );
  rows.forEach((id, index) => {
    notion.addRow({
      id,
      dataSourceId: CRM_TABLE,
      title: `Lead ${index}`,
      createdTime: `2026-09-0${index + 2}T00:00:00.000Z`,
    });
  });
  notion.capQueriesAt(2);
  const sync = await select(deps, syncs, [databaseNode(ACME.crm)]);

  expect(await drain(deps, sync)).toEqual({ ok: true, value: "done" });

  expect(await Promise.all([ACME.globex, ...rows].map((id) => upsertOf(deps, node(id))))).toEqual([
    "queued",
    "queued",
    "queued",
    "queued",
    "queued",
  ]);
});

// fails if: a cut query that no window of creation time can split passes as a complete read
it("a table Notion cuts where no window of creation time goes further ends the sync with the read incomplete", async () => {
  const { deps, syncs } = await service();
  for (const id of ["1a2b3c4d-0031-4000-8000-000000000031", "1a2b3c4d-0032-4000-8000-000000000032"]) {
    // The same minute as the recorded row: Notion's times have no finer grain.
    notion.addRow({ id, dataSourceId: CRM_TABLE, title: "Imported", createdTime: "2026-09-01T12:00:00.000Z" });
  }
  notion.capQueriesAt(2);
  const sync = await select(deps, syncs, [databaseNode(ACME.crm)]);

  expect(await drain(deps, sync)).toEqual({
    ok: false,
    error: { code: "notion_query_incomplete", retryable: false },
  });
});

// fails if: the selection is capped, or one of more roots than a single insert of the work list takes is refused
it("an Owner selects thousands of roots, all of them on the sync's work list", async () => {
  const { deps, syncs } = await service();
  const roots = Array.from({ length: 8_000 }, (_, index) => {
    const id = `1a2b3c4d-7000-4000-8000-${String(index).padStart(12, "0")}`;
    notion.addPage({ id, title: `Root ${index}`, paragraphs: [] });
    return node(id);
  });
  notion.setPageSize(100);

  const sync = await select(deps, syncs, roots);

  expect((await readConnectorSync(deps, { workspaceId, connectorId }))?.selection).toHaveLength(8_000);
  expect(await syncNotionBatch(deps, sync)).toEqual({ ok: true, value: "more" });
});
