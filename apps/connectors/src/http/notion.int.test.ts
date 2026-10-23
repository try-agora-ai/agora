import { ConnectorsContract, toPublicId } from "@agora/contracts";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { createTemporalSyncLauncher } from "../adapters/temporal-sync-launcher.ts";
import { createTemporalUpsertLauncher } from "../adapters/temporal-upsert-launcher.ts";
import { closeDb, type Db } from "../db/db.ts";
import type { Deps, NotionCadence } from "../deps.ts";
import type { SyncLauncher } from "../ports/sync-launcher.ts";
import type { UpsertLauncher } from "../ports/upsert-launcher.ts";
import { syncWorkflowId, upsertWorkflowId } from "../queues.ts";
import { CORE_TOKEN, removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { ACME, FakeNotion } from "../testing/fake-notion.ts";
import { FakeVault } from "../testing/fake-vault.ts";
import { firstTimer, historyText, startTemporal, syncWorkerFor, upsertWorkerFor } from "../testing/temporal.ts";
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
let realSyncLauncher: SyncLauncher;
let bucket: Awaited<ReturnType<typeof testBucket>>;
let db: Db;
let core: FakeCore;
let notion: FakeNotion;
let vault: FakeVault;
beforeAll(async () => {
  env = await startTemporal();
  const address = { address: env.address, namespace: env.namespace ?? "default" };
  upsertLauncher = createTemporalUpsertLauncher(address);
  realSyncLauncher = createTemporalSyncLauncher(address);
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
  await env?.teardown();
});

/** The syncs every test started: a synced connector's workflow goes on with its cycles (#252), and ends with the test. */
const startedSyncs: string[] = [];
afterEach(async () => {
  for (const syncId of startedSyncs.splice(0)) {
    const handle = env.client.workflow.getHandle(syncWorkflowId(syncId));
    if ((await handle.describe()).status.name === "RUNNING") await handle.terminate("the test ended");
  }
});

/** The Connectors with the fakes, and the ids of every sync and upsert they started, to wait for their ends. */
function connectors(options: { notionInlineWaitMs?: number; notionCadence?: NotionCadence } = {}) {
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
        await realSyncLauncher.launch(input);
      },
      close: () => Promise.resolve(),
    },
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

/** Runs both workers, as the service does, until `until` resolves: a synced connector's cycles go on meanwhile. */
async function running<T>(connectors: Connectors, until: () => Promise<T>): Promise<T> {
  const upsertWorker = await upsertWorkerFor(env, connectors.deps);
  const syncWorker = await syncWorkerFor(env, connectors.deps);
  return upsertWorker.runUntil(() => syncWorker.runUntil(until));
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
  const service = connectors();
  await ensureConnector(service);

  const listed = await service.app.request(`/v1/connectors/roots?${query()}`, { headers: auth });
  const refused = await select(service, [node(ACME.holidays)]);

  expect(ConnectorsContract.RootListResponse.parse(await listed.json())).toEqual({
    roots: [
      { node_id: node(ACME.minutes), kind: "page", title: "Board minutes", selected: false },
      { node_id: databaseNode(ACME.crm), kind: "database", title: "CRM", selected: false },
      { node_id: node(ACME.handbook), kind: "page", title: "Handbook", selected: false },
    ],
  });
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
