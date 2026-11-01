import { ConnectorsContract, toPublicId } from "@agora/contracts";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { createTemporalSyncLauncher } from "../adapters/temporal-sync-launcher.ts";
import { createTemporalUpsertLauncher } from "../adapters/temporal-upsert-launcher.ts";
import { closeDb, type Db } from "../db/db.ts";
import type { Deps, NotionCadence } from "../deps.ts";
import type { RootsReader, SyncLauncher, SyncResumer } from "../ports/sync-launcher.ts";
import type { UpsertLauncher } from "../ports/upsert-launcher.ts";
import { rootsReadWorkflowId, syncWorkflowId, upsertWorkflowId } from "../queues.ts";
import {
  CORE_TOKEN,
  FAST_SYNC_RETRY,
  LONG_DELAY_SYNC_RETRY,
  removeTestBucket,
  SYNC_RETRY,
  testBucket,
  testDb,
  testDeps,
} from "../testing/deps.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { ACME, FakeNotion } from "../testing/fake-notion.ts";
import { FakeVault } from "../testing/fake-vault.ts";
import {
  canceledTimers,
  failedActivities,
  firstTimer,
  historyText,
  openTimers,
  rootsWorkerFor,
  startTemporal,
  syncWorkerFor,
  upsertWorkerFor,
} from "../testing/temporal.ts";
import { createApp } from "./app.ts";

// #251: the API asks the Connectors for a Notion Connection's roots and selection; the sync reads what was selected
// from Notion and puts each page and database on the upsert queue to the Core, with its parents up to its root.

const API_TOKEN = "token-the-api-uses-on-the-connectors-0000";
// The Connection's access token: a canary that must not show anywhere but in the calls to Notion.
const NOTION_TOKEN = "secret_canary-notion-token-5f1e9d";
const auth = { authorization: `Bearer ${API_TOKEN}` };
const json = { ...auth, "content-type": "application/json" };

const workspaceA = "0199e5c2-0000-7000-8000-0000000000a1";
const workspaceB = "0199e5c2-0000-7000-8000-0000000000a2";
const connectionId = "0199e5c2-0000-7000-8000-0000000000c1";
const credentialId = "0199e5c2-0000-7000-8000-0000000000e1";
const dataSourceId = "datasource_0199e5c2-0000-7000-8000-0000000000b1";

// The table of the CRM database in `acme-workspace.json`.
const CRM_TABLE = "1a2b3c4d-0d52-4000-8000-000000000d52";

const node = (id: string) => `notion-${id}`;
const databaseNode = (id: string) => `notion-database-${id}`;

let env: TestWorkflowEnvironment;
let upsertLauncher: UpsertLauncher;
let realSyncLauncher: SyncLauncher & RootsReader & SyncResumer;
/** #317: the syncs of a test of a delay, whose batches give up after two attempts. */
let fastSyncLauncher: SyncLauncher;
/** #317: the syncs of a test of a delay cut short, whose batches give up after two attempts and then sleep 10 minutes. */
let longDelaySyncLauncher: SyncLauncher;
let bucket: Awaited<ReturnType<typeof testBucket>>;
let db: Db;
let core: FakeCore;
let notion: FakeNotion;
let vault: FakeVault;
beforeAll(async () => {
  env = await startTemporal();
  const address = { address: env.address, namespace: env.namespace ?? "default" };
  upsertLauncher = createTemporalUpsertLauncher(address);
  realSyncLauncher = createTemporalSyncLauncher({ ...address, retry: SYNC_RETRY });
  fastSyncLauncher = createTemporalSyncLauncher({ ...address, retry: FAST_SYNC_RETRY });
  longDelaySyncLauncher = createTemporalSyncLauncher({ ...address, retry: LONG_DELAY_SYNC_RETRY });
  bucket = await testBucket();
});
beforeEach(async () => {
  db = testDb();
  core = await new FakeCore({ token: CORE_TOKEN }).start();
  notion = await new FakeNotion({ token: NOTION_TOKEN, pageSize: 2 }).start();
  vault = await new FakeVault().start();
  return async () => {
    await Promise.all([core.close(), notion.close(), vault.close()]);
    await closeDb(db);
  };
});
afterAll(async () => {
  await removeTestBucket(bucket);
  await upsertLauncher?.close();
  await realSyncLauncher?.close();
  await fastSyncLauncher?.close();
  await longDelaySyncLauncher?.close();
  await env?.teardown();
});

/**
 * The syncs every test started: a synced connector's workflow goes on with its cycles (#252), and ends with the test;
 * and the reads of the roots (#318), which a test can leave under way.
 */
const startedSyncs: string[] = [];
const startedReads: string[] = [];
afterEach(async () => {
  const workflowIds = [
    ...startedSyncs.splice(0).map(syncWorkflowId),
    ...startedReads.splice(0).map(rootsReadWorkflowId),
  ];
  for (const workflowId of workflowIds) {
    const handle = env.client.workflow.getHandle(workflowId);
    if ((await handle.describe()).status.name === "RUNNING") await handle.terminate("the test ended");
  }
});

/** The Connectors with the fakes, and the ids of every sync and upsert they started, to wait for their ends. */
function connectors({
  readRoots = false,
  fastRetry = false,
  longDelay = false,
  ...options
}: {
  notionInlineWaitMs?: number;
  notionTimeoutMs?: number;
  notionCadence?: NotionCadence;
  readRoots?: boolean;
  /** #317: the sync's batches give up after two attempts, 50 ms apart. */
  fastRetry?: boolean;
  /** #317: the sync's batches give up after two attempts, and the delay that follows sleeps 10 minutes. */
  longDelay?: boolean;
} = {}) {
  vault.keep({
    workspaceId: toPublicId("workspace", workspaceA),
    credentialId: toPublicId("credential", credentialId),
    accessToken: NOTION_TOKEN,
    status: "active",
  });
  const started: { syncs: string[]; upserts: string[] } = { syncs: [], upserts: [] };
  const notionWaits: number[] = [];
  const notionCalls: string[] = [];
  const logs: string[] = [];
  const deps: Deps = testDeps({
    db,
    bucket,
    coreUrl: core.url,
    vaultUrl: vault.url,
    notionUrl: notion.url,
    launcher: {
      launch: async (input) => {
        started.upserts.push(input.upsertId);
        await upsertLauncher.launch(input);
      },
      close: () => Promise.resolve(),
    },
    syncLauncher: {
      launch: async (input) => {
        started.syncs.push(input.syncId);
        startedSyncs.push(input.syncId);
        await (longDelay ? longDelaySyncLauncher : fastRetry ? fastSyncLauncher : realSyncLauncher).launch(input);
      },
      close: () => Promise.resolve(),
    },
    // #318: a test of the roots reads them through Temporal; the others leave Notion to the sync they look at.
    ...(readRoots
      ? {
          rootsReader: {
            read: async (input) => {
              startedReads.push(input.readId);
              await realSyncLauncher.read(input);
            },
          },
        }
      : {}),
    notionWaits,
    notionCalls,
    ...options,
    logs,
  });
  return { app: createApp(deps, { apiToken: API_TOKEN }), deps, started, notionWaits, notionCalls, logs };
}

type Connectors = ReturnType<typeof connectors>;

const connectorBody = (workspaceId = workspaceA) => ({
  workspace_id: toPublicId("workspace", workspaceId),
  connection_id: toPublicId("connection", connectionId),
  provider: "notion",
  data_source_id: dataSourceId,
  credential_id: toPublicId("credential", credentialId),
});

const query = (workspaceId = workspaceA) =>
  `workspace_id=${toPublicId("workspace", workspaceId)}&connection_id=${toPublicId("connection", connectionId)}`;

async function ensureConnector({ app }: Connectors) {
  const response = await app.request("/v1/connectors", {
    method: "PUT",
    headers: json,
    body: JSON.stringify(connectorBody()),
  });
  expect(response.status).toBe(200);
}

const select = ({ app }: Connectors, rootIds: string[], workspaceId = workspaceA) =>
  app.request("/v1/connectors/selection", {
    method: "PUT",
    headers: json,
    body: JSON.stringify({
      workspace_id: toPublicId("workspace", workspaceId),
      connection_id: toPublicId("connection", connectionId),
      root_ids: rootIds,
    }),
  });

async function readSync({ app }: Connectors) {
  const response = await app.request(`/v1/connectors/sync?${query()}`, { headers: auth });
  expect(response.status).toBe(200);
  return ConnectorsContract.SyncResponse.parse(await response.json());
}

/** Resolves once the connector's sync is no longer `syncing`: its initial load ended, synced or in error. */
async function loaded(connectors: Connectors): Promise<void> {
  await expect
    .poll(async () => (await readSync(connectors)).status, { timeout: 60_000, interval: 50 })
    .not.toBe("syncing");
}

/**
 * Resolves once the sync's workflows ended their initial load (a superseded one ends; the connector's own goes on with
 * its cycles) and then every upsert they put on the queue has ended: by then, the Core kept all it will keep. The
 * workers must be running. Returns the workflows' histories.
 */
async function settled(connectors: Connectors) {
  const histories: unknown[] = [];
  for (const syncId of connectors.started.syncs) {
    const handle = env.client.workflow.getHandle(syncWorkflowId(syncId));
    await Promise.race([handle.result(), loaded(connectors)]);
    histories.push(await handle.fetchHistory());
  }
  for (const upsertId of connectors.started.upserts) {
    const handle = env.client.workflow.getHandle(upsertWorkflowId(upsertId));
    await handle.result();
    histories.push(await handle.fetchHistory());
  }
  return histories;
}

/** Runs the workers until the sync is `settled`, and stops them. Returns the workflows' histories. */
function settle(connectors: Connectors) {
  return running(connectors, () => settled(connectors));
}

/** The part of a workflow's history with its timers: their seconds come as a Long, read with `Number`. */
const TimerHistory = z.looseObject({
  events: z.array(
    z.looseObject({
      timerStartedEventAttributes: z
        .looseObject({ startToFireTimeout: z.looseObject({ seconds: z.unknown() }) })
        .nullish(),
    }),
  ),
});

/** The seconds of every timer a workflow's history started. */
function timersOf(history: unknown): number[] {
  return TimerHistory.parse(history).events.flatMap((event) => {
    const timeout = event.timerStartedEventAttributes?.startToFireTimeout;
    return timeout === undefined || timeout === null ? [] : [Number(timeout.seconds)];
  });
}

/** Runs the three workers, as the service does, until `until` resolves: a synced connector's cycles go on meanwhile. */
async function running<T>(connectors: Connectors, until: () => Promise<T>): Promise<T> {
  const upsertWorker = await upsertWorkerFor(env, connectors.deps);
  const syncWorker = await syncWorkerFor(env, connectors.deps);
  const rootsWorker = await rootsWorkerFor(env, connectors.deps);
  return upsertWorker.runUntil(() => syncWorker.runUntil(() => rootsWorker.runUntil(until)));
}

/** A cycle every second: a test sees one go by without waiting the 2 minutes of the configuration. */
const FAST_CYCLES: NotionCadence = { cycleMs: 1_000, sweepMs: 600_000 };

/** The Owner selects `rootIds`, and the sync runs to its end. */
async function selectAndSync(connectors: Connectors, rootIds: string[]) {
  const response = await select(connectors, rootIds);
  return { response, histories: await settle(connectors) };
}

/**
 * The Owner selects `rootIds`, and the initial load ends, inside `running`: a test of the cycles keeps the workers
 * running from the selection to its end. Workers stopped while the synced connector's cycles go on can be handed one of
 * its activities as they stop; Temporal then waits for that task's timeout, 15 minutes for a batch, and the cycles
 * with it.
 */
async function selectAndLoad(connectors: Connectors, rootIds: string[]): Promise<void> {
  expect((await select(connectors, rootIds)).status).toBe(202);
  await settled(connectors);
}

// fails if: the selected page or a page under it does not reach the Core, or its parents do not go up to the root
it("selecting a root page indexes it and its subpages, each with its parents up to the root", async () => {
  const service = connectors();
  await ensureConnector(service);

  const { response } = await selectAndSync(service, [node(ACME.handbook)]);

  expect(response.status).toBe(202);
  expect(core.search("30 days of vacation")).toEqual([
    { document_id: node(ACME.handbook), kind: "page", parents: [node(ACME.handbook)] },
  ]);
  expect(core.search("December 24")).toEqual([
    { document_id: node(ACME.holidays), kind: "page", parents: [node(ACME.holidays), node(ACME.handbook)] },
  ]);
  expect(core.search("anniversary")).toEqual([
    {
      document_id: node(ACME.regional),
      kind: "page",
      parents: [node(ACME.regional), node(ACME.holidays), node(ACME.handbook)],
    },
  ]);
  expect(core.kept.every((document) => document.data_source_id === dataSourceId)).toBe(true);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 6, truncated: 0, failed: 0 });
});

// fails if: a page that is not under a selected root reaches the Core
it("a page outside the selection is not indexed", async () => {
  const service = connectors();
  await ensureConnector(service);

  await selectAndSync(service, [node(ACME.handbook)]);

  expect(core.search("board approved")).toEqual([]);
  expect(core.kept.map((document) => document.document_id)).not.toContain(node(ACME.minutes));
});

// fails if: the rows of a selected database do not reach the Core, cannot be found by a property's value, or lack
// the database in their parents
it("selecting a database indexes its rows, found by the value of a property, with the database in their parents", async () => {
  const service = connectors();
  await ensureConnector(service);

  await selectAndSync(service, [databaseNode(ACME.crm)]);

  expect(core.search("Stage: Qualified lead")).toEqual([
    { document_id: node(ACME.globex), kind: "page", parents: [node(ACME.globex), databaseNode(ACME.crm)] },
  ]);
  expect(core.kept.map(({ document_id, kind, title }) => ({ document_id, kind, title }))).toContainEqual({
    document_id: databaseNode(ACME.crm),
    kind: "database",
    title: "CRM",
  });
  const tasks = await selectAndSync(connectors(), [node(ACME.handbook)]);
  expect(tasks.response.status).toBe(202);
  expect(core.search("Status: In progress")).toEqual([
    {
      document_id: node(ACME.beta),
      kind: "page",
      parents: [node(ACME.beta), databaseNode(ACME.tasks), node(ACME.handbook)],
    },
  ]);
});

// fails if: a 429 of Notion loses a page, or the sync does not wait what Notion asked
it("a 429 of Notion delays the sync by what it asks, without losing a page", async () => {
  const service = connectors();
  await ensureConnector(service);
  notion.rateLimitNext(3, 2);

  await selectAndSync(service, [node(ACME.handbook)]);

  expect(service.notionWaits).toEqual([2_000, 2_000, 2_000]);
  expect(service.notionCalls.filter((result) => result === "rate_limited")).toHaveLength(3);
  expect(core.kept.map((document) => document.document_id).sort()).toEqual(
    [ACME.handbook, ACME.holidays, ACME.regional, ACME.beta, ACME.designer]
      .map(node)
      .concat(databaseNode(ACME.tasks))
      .sort(),
  );
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 6, failed: 0 });
});

// fails if: the sync says synced, or counts its documents, while they are still on the queue, or counts an upsert the
// Core refused as a document
it("the sync stays syncing while its documents wait on the queue, and ends with the counts of what the Core indexed", async () => {
  const service = connectors();
  await ensureConnector(service);
  core.failNext(1, 400);

  await select(service, [node(ACME.handbook)]);
  const [syncId] = service.started.syncs;
  const handle = env.client.workflow.getHandle(syncWorkflowId(syncId ?? ""));
  const syncWorker = await syncWorkerFor(env, service.deps);
  // Only the sync's worker runs: its six upserts stay queued until the queue's worker runs too.
  let ended = false;
  const outcome = await syncWorker.runUntil(
    Promise.race([
      handle.result().then(() => {
        ended = true;
        return "ended";
      }),
      firstTimer(handle, () => ended).then(() => "waiting"),
    ]),
  );

  expect(outcome).toBe("waiting");
  expect(service.started.upserts).toHaveLength(6);
  expect(await readSync(service)).toMatchObject({ status: "syncing", documents: 0, failed: 0 });
  await settle(service);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 5, failed: 1 });
});

// fails if: a 429 longer than the Notion client waits itself is not waited by the workflow before Notion is called again
it("a 429 longer than the client waits is slept by the workflow, durably, and loses no page", async () => {
  const service = connectors({ notionInlineWaitMs: 0 });
  await ensureConnector(service);
  expect((await select(service, [node(ACME.handbook)])).status).toBe(202);
  // After the selection, which lists the roots: the sync's first call is the one rate limited.
  notion.rateLimitNext(1, 1);

  const histories = await settle(service);

  expect(service.notionWaits).toEqual([]);
  expect(timersOf(histories[0])).toContain(1);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 6, failed: 0 });
});

// fails if: a page past the ceiling of text is not cut, is not counted as cut in the state, or is not listed among the
// cut (#298)
it("a page past the ceiling of text is indexed cut, and counted among the cut in the state", async () => {
  const service = connectors();
  await ensureConnector(service);
  const archive = "1a2b3c4d-00ff-4000-8000-0000000000ff";
  // 21 paragraphs of 100,000 bytes: 2.1 MB of text, past the 2,000,000 bytes of the ceiling. ASCII, so the cut falls
  // on the ceiling itself (the cut at a character's boundary is the unit test's).
  notion.addPage({ id: archive, title: "Archive", paragraphs: Array.from({ length: 21 }, () => "a".repeat(100_000)) });

  await selectAndSync(service, [node(archive)]);

  const [document] = core.kept;
  const bytes = (document?.sections ?? []).reduce((sum, section) => sum + Buffer.byteLength(section.content ?? ""), 0);
  expect(bytes).toBe(2_000_000);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 1, truncated: 1 });
  // #298: the Connection's page lists it by node, which the Core names; Notion's sync skips nothing.
  const listed = async (list: string) =>
    ConnectorsContract.DocumentListResponse.parse(
      await (await service.app.request(`/v1/connectors/documents?${query()}&list=${list}`, { headers: auth })).json(),
    );
  expect(await listed("cut")).toEqual({
    documents: [{ node_id: node(archive), kind: "page", parent_id: null, name: null, reason: "cut" }],
    next_cursor: null,
  });
  expect(await listed("skipped")).toEqual({ documents: [], next_cursor: null });
});

// fails if: the roots are not those at the top of what the integration sees, or a root it does not see is selected
it("lists the roots the integration sees and refuses to select one it does not", async () => {
  const service = connectors({ readRoots: true });
  const createdAt = new Date();
  await ensureConnector(service);
  const unread = await listRoots(service);
  await running(service, () => rootsRead(service));

  const listed = await listRoots(service);
  const refused = await select(service, [node(ACME.holidays)]);

  // #318: the connector's creation started the read, and until it ends the list is empty and under way.
  expect(unread).toEqual({ roots: [], read_at: null, reading: true });
  expect(listed).toEqual({
    roots: [
      { node_id: node(ACME.minutes), kind: "page", title: "Board minutes", selected: false },
      { node_id: databaseNode(ACME.crm), kind: "database", title: "CRM", selected: false },
      { node_id: node(ACME.handbook), kind: "page", title: "Handbook", selected: false },
    ],
    read_at: expect.any(String),
    reading: false,
  });
  expect(new Date(listed.read_at ?? 0).getTime()).toBeGreaterThanOrEqual(createdAt.getTime());
  expect(startedReads).toHaveLength(1);
  expect(refused.status).toBe(422);
  expect(await refused.json()).toMatchObject({ code: "root_not_found" });
  expect(service.started.syncs).toEqual([]);
});

// fails if: the choice of what to sync cannot open a page to see the pages and databases under it, or another workspace
// reads them through this connector (#298)
it("opens a page into the pages and databases under it, a database into nothing, and only for its workspace", async () => {
  const service = connectors();
  await ensureConnector(service);
  const children = (nodeId: string, kind: string, workspace = workspaceA) =>
    service.app.request(`/v1/connectors/children?${query(workspace)}&node_id=${nodeId}&kind=${kind}`, {
      headers: auth,
    });

  const handbook = await children(node(ACME.handbook), "page");
  const holidays = await children(node(ACME.holidays), "page");
  const tasks = await children(databaseNode(ACME.tasks), "database");
  const other = await children(node(ACME.handbook), "page", workspaceB);

  expect([handbook.status, holidays.status, tasks.status, other.status]).toEqual([200, 200, 200, 404]);
  expect(ConnectorsContract.ChildListResponse.parse(await handbook.json())).toEqual({
    children: [
      { node_id: node(ACME.holidays), kind: "page", title: "Holidays" },
      { node_id: databaseNode(ACME.tasks), kind: "database", title: "Tasks" },
    ],
  });
  expect(ConnectorsContract.ChildListResponse.parse(await holidays.json())).toEqual({
    children: [{ node_id: node(ACME.regional), kind: "page", title: "Regional holidays" }],
  });
  expect(ConnectorsContract.ChildListResponse.parse(await tasks.json())).toEqual({ children: [] });
});

/** The roots as the Connectors answer them now. */
async function listRoots({ app }: Connectors, workspaceId = workspaceA) {
  const response = await app.request(`/v1/connectors/roots?${query(workspaceId)}`, { headers: auth });
  expect(response.status).toBe(200);
  return ConnectorsContract.RootListResponse.parse(await response.json());
}

/** Resolves once a read of the roots ended after `since` (#318): the workers must be running. */
async function rootsRead(connectors: Connectors, since = new Date(0)): Promise<void> {
  await expect
    .poll(
      async () => {
        const listed = await listRoots(connectors);
        return !listed.reading && listed.read_at !== null && new Date(listed.read_at) >= since;
      },
      // Under the test's own limit, so a read that never comes fails here.
      { timeout: 30_000, interval: 50 },
    )
    .toBe(true);
}

// fails if: listing the roots reads Notion's search, as every opening of "Choose what to sync" did, or answers in 2 s
// or more
it("with 30,000 pages in Notion, the roots answer from the Connectors without calling Notion, within 2 s", async () => {
  notion.addTopPages(30_000, "Page").setPageSize(100);
  const service = connectors({ readRoots: true });
  await ensureConnector(service);
  await running(service, () => rootsRead(service));

  const before = notion.calls.length;
  const startedAt = performance.now();
  const listed = await listRoots(service);
  const elapsedMs = performance.now() - startedAt;

  expect(notion.calls.slice(before)).toEqual([]);
  expect(elapsedMs).toBeLessThan(2_000);
  expect(listed.roots).toHaveLength(30_003);
  expect(listed.roots.slice(0, 2)).toEqual([
    { node_id: node(ACME.minutes), kind: "page", title: "Board minutes", selected: false },
    { node_id: databaseNode(ACME.crm), kind: "database", title: "CRM", selected: false },
  ]);
  expect(listed.reading).toBe(false);
});

/** The Owner asks for the roots to be read again (#318). */
const refreshRoots = ({ app }: Connectors, workspaceId = workspaceA) =>
  app.request("/v1/connectors/roots/refresh", {
    method: "POST",
    headers: json,
    body: JSON.stringify({
      workspace_id: toPublicId("workspace", workspaceId),
      connection_id: toPublicId("connection", connectionId),
    }),
  });

// fails if: a page shared with the integration after the last read of the roots never shows, the refresh reads
// nothing again, or the list before it already calls Notion
it("a page shared with the integration shows among the roots after a refresh", async () => {
  const service = connectors({ readRoots: true });
  await ensureConnector(service);
  await running(service, () => rootsRead(service));
  const onboarding = "1a2b3c4d-0318-4000-8000-000000000318";
  notion.addPage({ id: onboarding, title: "Onboarding", paragraphs: ["Welcome."] });

  const before = await listRoots(service);
  const requestedAt = new Date();
  const refreshed = await refreshRoots(service);
  const refreshedBody = ConnectorsContract.RootListResponse.parse(await refreshed.json());
  await running(service, () => rootsRead(service, requestedAt));
  const after = await listRoots(service);

  expect(before.roots.map((root) => root.title)).toEqual(["Board minutes", "CRM", "Handbook"]);
  expect(refreshed.status).toBe(202);
  expect(refreshedBody.reading).toBe(true);
  expect(after.roots).toEqual([
    { node_id: node(ACME.minutes), kind: "page", title: "Board minutes", selected: false },
    { node_id: databaseNode(ACME.crm), kind: "database", title: "CRM", selected: false },
    { node_id: node(ACME.handbook), kind: "page", title: "Handbook", selected: false },
    { node_id: node(onboarding), kind: "page", title: "Onboarding", selected: false },
  ]);
});

// fails if: the roots kept are read again only when an Owner asks, so a synced connector lists a page shared since its
// creation only after a refresh
it("a synced connector reads its roots again after each sweep, and a page shared meanwhile shows without a refresh", async () => {
  const service = connectors({ readRoots: true, notionCadence: { cycleMs: 1_000, sweepMs: 1_000 } });
  await ensureConnector(service);
  const onboarding = "1a2b3c4d-0318-4000-8000-000000000319";

  const after = await running(service, async () => {
    await rootsRead(service);
    await selectAndLoad(service, [node(ACME.minutes)]);
    notion.addPage({ id: onboarding, title: "Onboarding", paragraphs: ["Welcome."] });
    const sharedAt = new Date();
    await rootsRead(service, sharedAt);
    return listRoots(service);
  });

  expect(after.roots.map((root) => [root.title, root.selected])).toEqual([
    ["Board minutes", true],
    ["CRM", false],
    ["Handbook", false],
    ["Onboarding", false],
  ]);
  expect(startedReads.length).toBeGreaterThanOrEqual(2);
});

// fails if: the read of the roots waits behind the syncs: an Owner who connects Notion while the syncs of other
// connectors take every slot of their worker waits for the tree as long as those syncs last (#571)
it("the roots are read while the syncs of other connectors take every slot of their worker", async () => {
  // The cycles' looks held for longer than the read is waited for: a slot they take is not given back meanwhile.
  const service = connectors({ readRoots: true, notionCadence: FAST_CYCLES, notionTimeoutMs: 120_000 });
  // Another workspace's connector, with a Connection of its own: its sync takes the second slot.
  const other = {
    workspace_id: toPublicId("workspace", workspaceB),
    connection_id: toPublicId("connection", "0199e5c2-0000-7000-8000-0000000005b1"),
  };
  vault.keep({
    workspaceId: other.workspace_id,
    credentialId: toPublicId("credential", credentialId),
    accessToken: NOTION_TOKEN,
    status: "active",
  });
  const put = (body: object) =>
    service.app.request("/v1/connectors", { method: "PUT", headers: json, body: JSON.stringify(body) });
  expect((await put(connectorBody())).status).toBe(200);
  expect((await put({ ...connectorBody(workspaceB), ...other })).status).toBe(200);
  const otherQuery = `workspace_id=${other.workspace_id}&connection_id=${other.connection_id}`;
  const otherRoots = async () =>
    ConnectorsContract.RootListResponse.parse(
      await (await service.app.request(`/v1/connectors/roots?${otherQuery}`, { headers: auth })).json(),
    );
  const otherSync = async () =>
    ConnectorsContract.SyncResponse.parse(
      await (await service.app.request(`/v1/connectors/sync?${otherQuery}`, { headers: auth })).json(),
    ).status;

  await running(service, async () => {
    await rootsRead(service);
    await expect.poll(async () => (await otherRoots()).read_at, { timeout: 30_000, interval: 50 }).not.toBeNull();
    const selectOther = await service.app.request("/v1/connectors/selection", {
      method: "PUT",
      headers: json,
      body: JSON.stringify({ ...other, root_ids: [node(ACME.handbook)] }),
    });
    expect(selectOther.status).toBe(202);
    await selectAndLoad(service, [node(ACME.handbook)]);
    await expect.poll(otherSync, { timeout: 60_000, interval: 50 }).not.toBe("syncing");
    // Each connector's cycle stands at its look at Notion: both slots of the syncs' worker are taken.
    notion.holdEditedSearches();
    try {
      await expect.poll(() => notion.heldEditedSearches, { timeout: 30_000, interval: 20 }).toBe(2);
      const requestedAt = new Date();
      expect((await refreshRoots(service)).status).toBe(202);
      await rootsRead(service, requestedAt);
    } finally {
      notion.releaseEditedSearches();
    }
  });
});

// fails if: a read of the roots ends without a log line of how many it kept and how long it took, or one names a title
it("each read of the roots logs how many it kept and how long it took, without a title", async () => {
  const service = connectors({ readRoots: true });
  await ensureConnector(service);
  await running(service, () => rootsRead(service));

  const lines = service.logs.map((line) => JSON.parse(line)).filter((line) => line.msg === "notion roots read");

  expect(lines).toEqual([
    expect.objectContaining({
      workspaceId: toPublicId("workspace", workspaceA),
      connectionId: toPublicId("connection", connectionId),
      readId: rootsReadWorkflowId(startedReads[0] ?? ""),
      roots: 3,
      durationMs: expect.any(Number),
    }),
  ]);
  for (const title of ["Board minutes", "CRM", "Handbook"]) expect(service.logs.join("\n")).not.toContain(title);
});

// fails if: a read of the roots Notion refuses leaves the connector showing a read under way for good, lists nothing
// as if Notion shared nothing, or never lists the roots once Notion takes the token again (#255)
it("a read of the roots with a token Notion refuses answers the source unavailable, and the next one lists them once Notion takes it", async () => {
  notion.refuseToken();
  const service = connectors({ readRoots: true });
  await ensureConnector(service);

  const listRoute = `/v1/connectors/roots?${query()}`;
  const refused = await running(service, async () => {
    await expect
      .poll(async () => (await readSync(service)).connection_state, { timeout: 30_000, interval: 50 })
      .toBe("needs_reconnecting");
    await expect
      .poll(async () => (await listRoots(service).catch(() => undefined)) === undefined, { timeout: 30_000 })
      .toBe(true);
    return service.app.request(listRoute, { headers: auth });
  });
  notion.acceptToken(NOTION_TOKEN);
  const listed = await running(service, async () => {
    await expect
      .poll(async () => (await service.app.request(listRoute, { headers: auth })).status, { timeout: 30_000 })
      .toBe(200);
    await rootsRead(service);
    return listRoots(service);
  });

  expect(refused.status).toBe(503);
  expect(await refused.json()).toMatchObject({ code: "source_unavailable" });
  // fails if: a background failure cannot be linked to the Connection whose tree the browser is waiting for
  expect(
    service.logs.map((line) => JSON.parse(line)).find((line) => line.msg === "notion roots read attempt failed"),
  ).toMatchObject({
    workspaceId: toPublicId("workspace", workspaceA),
    connectionId: toPublicId("connection", connectionId),
    code: "notion_unauthorized",
  });
  expect(listed.roots.map((root) => root.title)).toEqual(["Board minutes", "CRM", "Handbook"]);
  expect((await readSync(service)).connection_state).toBe("authorized");
});

// fails if: a 429 longer than the client waits ends the read of the roots, or is slept outside the workflow's history
it("a 429 longer than the client waits is slept by the read of the roots, which then keeps them", async () => {
  notion.rateLimitNext(1, 2);
  const service = connectors({ readRoots: true, notionInlineWaitMs: 1_000 });
  await ensureConnector(service);
  await running(service, () => rootsRead(service));
  const history = await env.client.workflow.getHandle(rootsReadWorkflowId(startedReads[0] ?? "")).fetchHistory();

  expect(timersOf(history)).toEqual([2]);
  expect((await listRoots(service)).roots).toHaveLength(3);
});

// fails if: the selection trusts the roots kept by the last read, and syncs a root the integration no longer sees
it("selecting a root the integration stopped seeing since the last read is refused with root_not_found", async () => {
  const service = connectors({ readRoots: true });
  await ensureConnector(service);
  await running(service, () => rootsRead(service));
  notion.unshare(ACME.handbook);

  const listed = await listRoots(service);
  const searches = () => notion.calls.filter((call) => call === "POST /v1/search").length;
  const searchesBefore = searches();
  const refused = await select(service, [node(ACME.handbook)]);
  const accepted = await select(service, [node(ACME.minutes)]);

  expect(listed.roots.map((root) => root.node_id)).toContain(node(ACME.handbook));
  expect(refused.status).toBe(422);
  expect(await refused.json()).toMatchObject({ code: "root_not_found" });
  expect(accepted.status).toBe(202);
  expect(service.started.syncs).toHaveLength(1);
  expect(searches()).toBe(searchesBefore);
});

// fails if: a root already selected is taken as seen because it was checked when first selected, so selecting it again
// once it was unshared starts a sync of a root the integration no longer sees
it("selecting again a root already selected and unshared since is refused with root_not_found", async () => {
  const service = connectors({ readRoots: true });
  await ensureConnector(service);
  await running(service, () => rootsRead(service));
  const first = await select(service, [node(ACME.handbook)]);
  notion.unshare(ACME.handbook);

  const refused = await select(service, [node(ACME.handbook)]);

  expect(first.status).toBe(202);
  expect(refused.status).toBe(422);
  expect(await refused.json()).toMatchObject({ code: "root_not_found" });
  expect(service.started.syncs).toHaveLength(1);
});

// fails if: the selection checks only that Notion still gives the root, so a page moved under another page the
// integration sees, which the roots no longer list, is synced as a root of its own
it("selecting a root moved under another page since the last read is refused with root_not_found", async () => {
  const service = connectors({ readRoots: true });
  await ensureConnector(service);
  await running(service, () => rootsRead(service));
  notion.movePage(ACME.minutes, ACME.handbook);

  const refused = await select(service, [node(ACME.minutes)]);
  const accepted = await select(service, [node(ACME.handbook)]);

  expect(refused.status).toBe(422);
  expect(await refused.json()).toMatchObject({ code: "root_not_found" });
  expect(accepted.status).toBe(202);
  expect(service.started.syncs).toHaveLength(1);
});

// fails if: the selection takes a root Notion still gives but keeps in the trash as one the integration sees
it("selecting a root put in the trash since the last read is refused with root_not_found", async () => {
  const service = connectors({ readRoots: true });
  await ensureConnector(service);
  await running(service, () => rootsRead(service));
  notion.trashPage(ACME.minutes);

  const refused = await select(service, [node(ACME.minutes)]);

  expect(refused.status).toBe(422);
  expect(await refused.json()).toMatchObject({ code: "root_not_found" });
  expect(service.started.syncs).toEqual([]);
});

// fails if: another workspace lists the roots this workspace's connector kept, or starts a read of them
it("another workspace neither lists the roots kept for the connector nor refreshes them", async () => {
  const service = connectors({ readRoots: true });
  await ensureConnector(service);
  await running(service, () => rootsRead(service));
  const reads = startedReads.length;
  const calls = notion.calls.length;

  const listed = await service.app.request(`/v1/connectors/roots?${query(workspaceB)}`, { headers: auth });
  const refreshed = await refreshRoots(service, workspaceB);

  expect([listed.status, refreshed.status]).toEqual([404, 404]);
  expect(await listed.text()).not.toContain("Handbook");
  expect(startedReads.length).toBe(reads);
  expect(notion.calls.length).toBe(calls);
  expect((await listRoots(service)).roots).toHaveLength(3);
});

// fails if: another workspace reads the roots or the sync of this workspace's connector, or selects for it
it("another workspace does not read the roots nor the sync of the connector, nor selects for it", async () => {
  const service = connectors();
  await ensureConnector(service);

  const roots = await service.app.request(`/v1/connectors/roots?${query(workspaceB)}`, { headers: auth });
  const sync = await service.app.request(`/v1/connectors/sync?${query(workspaceB)}`, { headers: auth });
  const selected = await select(service, [node(ACME.handbook)], workspaceB);

  expect([roots.status, sync.status, selected.status]).toEqual([404, 404, 404]);
  expect(notion.calls).toEqual([]);
});

// fails if: a token Notion refuses leaves the sync reading or synced, or ends it instead of the wait for a
// reconnection (#255), or is told as anything but the source unavailable
it("a token Notion refuses pauses the sync until a reconnection, and the roots answer the source as unavailable", async () => {
  const service = connectors();
  await ensureConnector(service);
  expect((await select(service, [node(ACME.handbook)])).status).toBe(202);
  const syncId = service.started.syncs.at(-1) ?? "";
  const handle = env.client.workflow.getHandle(syncWorkflowId(syncId));

  notion.refuseToken();
  const syncWorker = await syncWorkerFor(env, service.deps);
  await syncWorker.runUntil(firstTimer(handle, () => false));
  const roots = await service.app.request(`/v1/connectors/roots?${query()}`, { headers: auth });
  const running = (await handle.describe()).status.name;
  await handle.terminate("the test ends");

  expect(await readSync(service)).toMatchObject({
    connection_state: "needs_reconnecting",
    reconnect_reason: "provider_unauthorized",
    status: "syncing",
    error_code: null,
    documents: 0,
  });
  expect(running).toBe("RUNNING");
  expect(roots.status).toBe(503);
  expect(await roots.json()).toMatchObject({ code: "source_unavailable" });
  expect(core.kept).toEqual([]);
});

// fails if: Notion down past the batch's attempts ends the sync in error, which nothing resumes but a new selection,
// instead of a delay that ends by itself once Notion answers again (#317)
it("Notion down past the batch's attempts delays the sync, which reaches synced by itself once Notion is back", async () => {
  const service = connectors({ fastRetry: true });
  await ensureConnector(service);
  expect((await select(service, [node(ACME.handbook)])).status).toBe(202);
  notion.goDown();

  const delayed = await running(service, async () => {
    await expect
      .poll(async () => (await readSync(service)).delayed_code, { timeout: 30_000, interval: 50 })
      .toBe("notion_unavailable");
    const state = await readSync(service);
    notion.comeBack();
    await loaded(service);
    return state;
  });

  expect(delayed).toMatchObject({ status: "syncing", error_code: null, delayed_code: "notion_unavailable" });
  expect(delayed.delayed_since).not.toBeNull();
  expect(await readSync(service)).toMatchObject({
    status: "synced",
    error_code: null,
    delayed_code: null,
    delayed_since: null,
    documents: 6,
  });
});

// fails if: a reconnection while the sync is delayed waits for the delay's sleep, up to an hour, instead of taking the
// step again at once (#317)
it("a reconnection while the sync is delayed cuts the delay's sleep short, and the sync takes its step again at once", async () => {
  const service = connectors({ longDelay: true });
  await ensureConnector(service);
  expect((await select(service, [node(ACME.handbook)])).status).toBe(202);
  notion.goDown();
  const syncId = service.started.syncs[0] ?? "";
  const handle = env.client.workflow.getHandle(syncWorkflowId(syncId));

  const delayed = await running(service, async () => {
    await expect
      .poll(async () => (await readSync(service)).delayed_code, { timeout: 30_000, interval: 50 })
      .toBe("notion_unavailable");
    const state = await readSync(service);
    // The delay is recorded before its wait's timer starts: a signal sent in between never meets the wait.
    await expect.poll(() => openTimers(handle), { timeout: 30_000, interval: 50 }).toBe(1);
    notion.comeBack();
    await realSyncLauncher.resume({ syncId });
    // The delay sleeps 10 minutes: the sync reaches synced well before only if the signal ended its sleep.
    await expect.poll(async () => (await readSync(service)).status, { timeout: 20_000, interval: 100 }).toBe("synced");
    return state;
  });

  expect(delayed).toMatchObject({ status: "syncing", delayed_code: "notion_unavailable" });
  expect(await canceledTimers(handle)).toBe(1);
  expect(await readSync(service)).toMatchObject({
    status: "synced",
    error_code: null,
    delayed_code: null,
    delayed_since: null,
    documents: 6,
  });
});

// fails if: the Connection's token shows in a log line, in Temporal's history, in the Connectors' tables or answers
it("the token never shows in the logs, the workflows' history, the tables nor the answers", async () => {
  const service = connectors();
  await ensureConnector(service);

  const { response, histories } = await selectAndSync(service, [node(ACME.handbook)]);
  const answers = [
    await response.text(),
    await (await service.app.request(`/v1/connectors/roots?${query()}`, { headers: auth })).text(),
    await (await service.app.request(`/v1/connectors/sync?${query()}`, { headers: auth })).text(),
  ];
  const tables = await db.$client.query(
    "select row_to_json(c)::text as row from connector c union all select row_to_json(n)::text from notion_node n",
  );

  expect(service.logs.length).toBeGreaterThan(0);
  expect(core.kept.length).toBe(6);
  for (const text of [
    ...service.logs,
    ...histories.map(historyText),
    ...answers,
    ...tables.rows.map((row) => row.row),
  ]) {
    expect(text).not.toContain("canary-notion-token");
  }
});

// #252: once synced, the connector keeps the Core up to date with Notion, cycle after cycle.

// fails if: a page created under a selected root after the initial load never reaches the Core, or reaches it out of
// the root's tree, where the Collection that holds the root does not find it
it("a page created under a selected root is searchable after the next cycle, under that root", async () => {
  const service = connectors({ notionCadence: FAST_CYCLES });
  await ensureConnector(service);
  const leave = "1a2b3c4d-0005-4000-8000-000000000005";

  await running(service, async () => {
    await selectAndLoad(service, [node(ACME.handbook)]);
    notion.addPage({
      id: leave,
      parentId: ACME.holidays,
      title: "Parental leave",
      paragraphs: ["Twenty weeks of parental leave."],
    });
    await expect
      .poll(() => core.search("twenty weeks"), { timeout: 30_000, interval: 100 })
      .toEqual([
        { document_id: node(leave), kind: "page", parents: [node(leave), node(ACME.holidays), node(ACME.handbook)] },
      ]);
    await expect.poll(async () => (await readSync(service)).documents, { timeout: 10_000, interval: 50 }).toBe(7);
  });

  const handle = env.client.workflow.getHandle(syncWorkflowId(service.started.syncs[0] ?? ""));
  expect(timersOf(await handle.fetchHistory())).toContain(1);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 7, failed: 0 });
});

/** A cycle every second and a sweep after each: a test sees a sweep go by without waiting 10 minutes. */
const FAST_SWEEPS: NotionCadence = { cycleMs: 1_000, sweepMs: 1_000 };

// fails if: a page deleted in Notion, put in its trash or unshared with the integration stays in the search after the
// sweep, or the state still counts it
it("pages deleted, in the trash or unshared with the integration leave the search after the sweep", async () => {
  const service = connectors({ notionCadence: FAST_SWEEPS });
  await ensureConnector(service);

  await running(service, async () => {
    await selectAndLoad(service, [node(ACME.handbook)]);
    expect(core.search("anniversary")).toHaveLength(1);
    notion.trashPage(ACME.regional);
    notion.deletePage(ACME.beta);
    notion.unshare(ACME.designer);
    await expect
      .poll(() => [...core.removed].sort(), { timeout: 30_000, interval: 100 })
      .toEqual([node(ACME.regional), node(ACME.beta), node(ACME.designer)].sort());
  });

  expect(core.search("anniversary")).toEqual([]);
  expect(core.search("Status: In progress")).toEqual([]);
  expect(core.search("December 24")).toHaveLength(1);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 3, failed: 0 });
});

// fails if: an edited page keeps its old text in the search, or its new text never reaches the Core, or a cycle's
// history carries the text it read
it("an edited page has its new text in the search after the next cycle, and the old one is gone", async () => {
  const service = connectors({ notionCadence: FAST_CYCLES });
  await ensureConnector(service);

  await running(service, async () => {
    await selectAndLoad(service, [node(ACME.handbook)]);
    expect(core.search("December 24")).toHaveLength(1);
    notion.editPage(ACME.holidays, ["The office closes on canary-holiday-text Carnival Monday."]);
    await expect
      .poll(() => core.search("Carnival Monday"), { timeout: 30_000, interval: 100 })
      .toEqual([
        { document_id: node(ACME.holidays), kind: "page", parents: [node(ACME.holidays), node(ACME.handbook)] },
      ]);
  });

  expect(core.search("December 24")).toEqual([]);
  const history = await env.client.workflow.getHandle(syncWorkflowId(service.started.syncs[0] ?? "")).fetchHistory();
  expect(historyText(history)).not.toContain("canary-holiday-text");
});

// fails if: a row added to a selected database after the initial load never reaches the Core, or not under the database
it("a row added to a selected database is searchable after the next cycle, under the database", async () => {
  const service = connectors({ notionCadence: FAST_CYCLES });
  await ensureConnector(service);
  const initech = "1a2b3c4d-0014-4000-8000-000000000014";

  await running(service, async () => {
    await selectAndLoad(service, [databaseNode(ACME.crm)]);
    notion.addRow({ id: initech, dataSourceId: CRM_TABLE, title: "Initech", createdTime: new Date().toISOString() });
    await expect
      .poll(() => core.search("Initech"), { timeout: 30_000, interval: 100 })
      .toEqual([{ document_id: node(initech), kind: "page", parents: [node(initech), databaseNode(ACME.crm)] }]);
  });
});

// fails if: a page moved to another place inside the selection keeps its old parents, or the pages under it do, so a
// Collection of its new place does not find them
it("a page moved inside the selection is found under its new place, and so are the pages under it", async () => {
  const service = connectors({ notionCadence: FAST_CYCLES });
  await ensureConnector(service);
  const moved = [node(ACME.beta), databaseNode(ACME.tasks), node(ACME.handbook)];

  await running(service, async () => {
    await selectAndLoad(service, [node(ACME.handbook)]);
    notion.movePage(ACME.holidays, ACME.beta);
    await expect
      .poll(() => [...core.search("December 24"), ...core.search("anniversary")], { timeout: 30_000, interval: 100 })
      .toEqual([
        { document_id: node(ACME.holidays), kind: "page", parents: [node(ACME.holidays), ...moved] },
        {
          document_id: node(ACME.regional),
          kind: "page",
          parents: [node(ACME.regional), node(ACME.holidays), ...moved],
        },
      ]);
  });
});

// fails if: a page moved out of the selection stays in the search after the sweep, or takes its old place with it
it("a page moved out of the selection leaves the search after the sweep", async () => {
  const service = connectors({ notionCadence: FAST_SWEEPS });
  await ensureConnector(service);

  await running(service, async () => {
    await selectAndLoad(service, [node(ACME.handbook)]);
    notion.movePage(ACME.regional, ACME.minutes);
    await expect.poll(() => core.removed, { timeout: 30_000, interval: 100 }).toEqual([node(ACME.regional)]);
  });

  expect(core.search("anniversary")).toEqual([]);
  expect(core.search("December 24")).toHaveLength(1);
  expect(core.search("board approved")).toEqual([]);
});

// fails if: the documents of a root the Owner no longer selects stay in the search (ADR-0049 left them to #252)
it("a root the Owner no longer selects leaves the search after the sweep, with the pages under it", async () => {
  const service = connectors({ notionCadence: FAST_SWEEPS });
  await ensureConnector(service);

  await running(service, async () => {
    await selectAndLoad(service, [node(ACME.handbook), node(ACME.minutes)]);
    expect(core.search("board approved")).toHaveLength(1);
    await selectAndLoad(service, [node(ACME.minutes)]);
    await expect
      .poll(() => core.search("December 24").length + core.search("anniversary").length, {
        timeout: 30_000,
        interval: 100,
      })
      .toBe(0);
  });

  expect(core.search("board approved")).toHaveLength(1);
  expect([...core.removed].sort()).toEqual(
    [ACME.handbook, ACME.holidays, ACME.regional, ACME.beta, ACME.designer]
      .map(node)
      .concat(databaseNode(ACME.tasks))
      .sort(),
  );
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 1, failed: 0 });
});

// fails if: a token Notion refuses during the cycles leaves the connector as authorized, though nothing it shows is kept
// up to date any more, or ends the sync and its cycles instead of the wait for a reconnection (#255)
it("a token Notion refuses during the cycles makes the connector need reconnecting, and its cycles wait", async () => {
  const service = connectors({ notionCadence: FAST_CYCLES });
  await ensureConnector(service);

  const status = await running(service, async () => {
    await selectAndLoad(service, [node(ACME.handbook)]);
    notion.refuseToken();
    await expect
      .poll(async () => (await readSync(service)).connection_state, { timeout: 30_000, interval: 50 })
      .toBe("needs_reconnecting");
    return (await env.client.workflow.getHandle(syncWorkflowId(service.started.syncs[0] ?? "")).describe()).status.name;
  });

  expect(status).toBe("RUNNING");
  expect(await readSync(service)).toMatchObject({
    connection_state: "needs_reconnecting",
    reconnect_reason: "provider_unauthorized",
    status: "synced",
    documents: 6,
  });
});

// fails if: a document whose upsert failed for the Core down stays failed until someone edits it in Notion, instead of
// going back to the Core in a cycle after the Core is back (#317)
it("pages whose upserts failed with the Core down are indexed in a cycle after the Core is back", async () => {
  const service = connectors({ notionCadence: FAST_CYCLES });
  await ensureConnector(service);
  core.upsertsDown();

  const failed = await running(service, async () => {
    await selectAndLoad(service, [node(ACME.handbook)]);
    const state = await readSync(service);
    core.upsertsBack();
    await expect.poll(async () => (await readSync(service)).documents, { timeout: 30_000, interval: 100 }).toBe(6);
    return state;
  });

  expect(failed).toMatchObject({ status: "synced", documents: 0, failed: 6 });
  expect(core.search("December 24")).toHaveLength(1);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 6, failed: 0, delayed_code: null });
});

// fails if: Notion down during a sweep past the batch's attempts ends the synced sync in error, and its cycles with it,
// instead of a delay after which the sweep goes on from where it stopped (#317)
it("Notion down during a sweep past the batch's attempts delays the synced sync, whose sweep goes on once Notion is back", async () => {
  const service = connectors({ notionCadence: FAST_SWEEPS, fastRetry: true });
  await ensureConnector(service);

  const delayed = await running(service, async () => {
    await selectAndLoad(service, [node(ACME.handbook)]);
    // The cycle's look searches Notion; the sweep reads each page it checks.
    notion.goDown(/^GET /);
    await expect
      .poll(async () => (await readSync(service)).delayed_code, { timeout: 30_000, interval: 50 })
      .toBe("notion_unavailable");
    const state = await readSync(service);
    notion.deletePage(ACME.beta);
    notion.comeBack();
    await expect.poll(() => core.removed, { timeout: 30_000, interval: 100 }).toEqual([node(ACME.beta)]);
    await expect.poll(async () => (await readSync(service)).delayed_code, { timeout: 10_000, interval: 50 }).toBeNull();
    return state;
  });

  const handle = env.client.workflow.getHandle(syncWorkflowId(service.started.syncs[0] ?? ""));
  expect(new Set(await failedActivities(handle))).toEqual(new Set(["sweepNotionBatch"]));
  expect(delayed).toMatchObject({
    status: "synced",
    error_code: null,
    delayed_code: "notion_unavailable",
    documents: 6,
  });
  expect(await readSync(service)).toMatchObject({
    status: "synced",
    error_code: null,
    delayed_code: null,
    documents: 5,
  });
});

// fails if: a refusal of the Core, the same on every attempt, delays the sync for good instead of ending it in error,
// where the state tells that its index stopped following Notion (#317)
it("a removal the Core refuses during a sweep still ends the synced sync in error, not delayed", async () => {
  const service = connectors({ notionCadence: FAST_SWEEPS, fastRetry: true });
  await ensureConnector(service);

  await running(service, async () => {
    await selectAndLoad(service, [node(ACME.handbook)]);
    core.failNext(1, 400);
    notion.deletePage(ACME.beta);
    await expect.poll(async () => (await readSync(service)).status, { timeout: 30_000, interval: 50 }).toBe("error");
  });

  expect(await readSync(service)).toMatchObject({
    status: "error",
    error_code: "core_refused",
    delayed_code: null,
    delayed_since: null,
  });
});

// fails if: a table Notion cuts with no way to read the rest delays the sync for good instead of ending it in error (#317)
it("a table Notion cuts where no window of creation time goes further still ends the sync in error, not delayed", async () => {
  const service = connectors({ fastRetry: true });
  await ensureConnector(service);
  for (const id of ["1a2b3c4d-0031-4000-8000-000000000031", "1a2b3c4d-0032-4000-8000-000000000032"]) {
    // The same minute as the recorded row: Notion's times have no finer grain.
    notion.addRow({ id, dataSourceId: CRM_TABLE, title: "Imported", createdTime: "2026-09-01T12:00:00.000Z" });
  }
  notion.capQueriesAt(2);

  await selectAndSync(service, [databaseNode(ACME.crm)]);

  expect(await readSync(service)).toMatchObject({
    status: "error",
    error_code: "notion_query_incomplete",
    delayed_code: null,
    delayed_since: null,
  });
});

/** Resolves once a cycle stands at its start, its look at Notion held (`FakeNotion.holdEditedSearches`). */
const cycleHeld = () => expect.poll(() => notion.heldEditedSearches, { timeout: 30_000, interval: 20 }).toBe(1);

// fails if: a cycle or a sweep logs without its counts or its duration, or with a title (ADR-0014)
it("each cycle and each sweep log their counts and how long they took, without a title", async () => {
  const service = connectors({ notionCadence: FAST_SWEEPS });
  await ensureConnector(service);
  const leave = "1a2b3c4d-0005-4000-8000-000000000005";
  const lines = () => service.logs.map((line) => z.record(z.string(), z.unknown()).parse(JSON.parse(line)));
  const last = (msg: string) => lines().findLast((line) => line.msg === msg);

  notion.holdEditedSearches();
  await running(service, async () => {
    await selectAndLoad(service, [node(ACME.handbook)]);
    // Notion changes while a cycle stands at its start: its look, its sweep and its batches all see the change.
    await cycleHeld();
    notion.addPage({ id: leave, parentId: ACME.holidays, title: "Parental leave", paragraphs: ["Twenty weeks."] });
    notion.trashPage(ACME.regional);
    notion.releaseEditedSearches().holdEditedSearches();
    // The next cycle stands at its start: the one that saw the change logged its sweep and its end.
    await cycleHeld();
    notion.releaseEditedSearches();
  });

  const cycle = last("notion cycle finished");
  const sweep = last("notion sweep finished");
  expect(cycle).toMatchObject({ workspaceId: toPublicId("workspace", workspaceA), created: 1, edited: 1 });
  // Holidays, edited, is on the work list again: the sweep checks the five other documents the sync read.
  expect(sweep).toMatchObject({ connectionId: toPublicId("connection", connectionId), checked: 5, removed: 1 });
  expect([typeof cycle?.durationMs, typeof sweep?.durationMs]).toEqual(["number", "number"]);
  expect(service.logs.join("\n")).not.toMatch(/Parental leave|Regional holidays|Handbook/);
});
