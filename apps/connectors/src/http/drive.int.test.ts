import { ConnectorsContract, toPublicId } from "@agora/contracts";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { createTemporalSyncLauncher } from "../adapters/temporal-sync-launcher.ts";
import { createTemporalUpsertLauncher } from "../adapters/temporal-upsert-launcher.ts";
import { closeDb, type Db } from "../db/db.ts";
import type { Deps } from "../deps.ts";
import type { UpsertLauncher } from "../ports/upsert-launcher.ts";
import { syncWorkflowId, upsertWorkflowId } from "../queues.ts";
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
import { ACME_DRIVE, FakeDrive } from "../testing/fake-drive.ts";
import { FakeVault } from "../testing/fake-vault.ts";
import {
  canceledTimers,
  failedActivities,
  firstTimer,
  historyText,
  openTimers,
  startTemporal,
  syncWorkerFor,
  upsertWorkerFor,
} from "../testing/temporal.ts";
import { createApp } from "./app.ts";

// #253: the API asks the Connectors for a Google Drive Connection's roots and selection; the sync reads the selected
// folders and everything under them from Drive, and puts each supported file on the upsert queue to the Core, with
// its parents up the chain of folders.

const API_TOKEN = "token-the-api-uses-on-the-connectors-0000";
// The Connection's access token: a canary that must not show anywhere but in the calls to Google.
const DRIVE_TOKEN = "ya29.canary-drive-token-7c4b2a";
const auth = { authorization: `Bearer ${API_TOKEN}` };
const json = { ...auth, "content-type": "application/json" };

const workspaceA = "0199e5c2-0000-7000-8000-0000000000a1";
const workspaceB = "0199e5c2-0000-7000-8000-0000000000a2";
const connectionId = "0199e5c2-0000-7000-8000-0000000000c2";
const credentialId = "0199e5c2-0000-7000-8000-0000000000e2";
const dataSourceId = "datasource_0199e5c2-0000-7000-8000-0000000000b2";

const node = (id: string) => `gdrive-${id}`;

let env: TestWorkflowEnvironment;
let upsertLauncher: UpsertLauncher;
let realSyncLauncher: ReturnType<typeof createTemporalSyncLauncher>;
/** #317: the syncs of a test of a delay, whose batches give up after two attempts. */
let fastSyncLauncher: ReturnType<typeof createTemporalSyncLauncher>;
/** #317: the syncs of a test of a delay cut short, whose batches give up after two attempts and then sleep 10 minutes. */
let longDelaySyncLauncher: ReturnType<typeof createTemporalSyncLauncher>;
let bucket: Awaited<ReturnType<typeof testBucket>>;
let db: Db;
let core: FakeCore;
let drive: FakeDrive;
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
  core = await new FakeCore({ token: CORE_TOKEN, readsFiles: true }).start();
  drive = await new FakeDrive({ token: DRIVE_TOKEN, pageSize: 3 }).start();
  vault = await new FakeVault().start();
  return async () => {
    await Promise.all([core.close(), drive.close(), vault.close()]);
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

/** The syncs every test started: a synced connector's workflow goes on with its cycles (#254), and ends with the test. */
const startedSyncs: string[] = [];
afterEach(async () => {
  for (const syncId of startedSyncs.splice(0)) {
    const handle = env.client.workflow.getHandle(syncWorkflowId(syncId));
    if ((await handle.describe()).status.name === "RUNNING") await handle.terminate("the test ended");
  }
});

/** The Connectors with the fakes, and the ids of every sync and upsert they started, to wait for their ends. */
function connectors(options: { driveCycleMs?: number; fastRetry?: boolean; longDelay?: boolean } = {}) {
  vault.keep({
    workspaceId: toPublicId("workspace", workspaceA),
    credentialId: toPublicId("credential", credentialId),
    accessToken: DRIVE_TOKEN,
    status: "active",
  });
  const started: { syncs: string[]; upserts: string[] } = { syncs: [], upserts: [] };
  const driveWaits: number[] = [];
  const driveCalls: string[] = [];
  const logs: string[] = [];
  const deps: Deps = testDeps({
    db,
    bucket,
    coreUrl: core.url,
    vaultUrl: vault.url,
    driveUrl: drive.url,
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
        const launcher = options.longDelay
          ? longDelaySyncLauncher
          : options.fastRetry
            ? fastSyncLauncher
            : realSyncLauncher;
        await launcher.launch(input);
      },
      close: () => Promise.resolve(),
    },
    syncResumer: realSyncLauncher,
    driveWaits,
    driveCalls,
    ...(options.driveCycleMs === undefined ? {} : { driveCycleMs: options.driveCycleMs }),
    logs,
  });
  return { app: createApp(deps, { apiToken: API_TOKEN }), deps, started, driveWaits, driveCalls, logs };
}

type Connectors = ReturnType<typeof connectors>;

async function ensureConnector({ app }: Connectors) {
  const response = await app.request("/v1/connectors", {
    method: "PUT",
    headers: json,
    body: JSON.stringify({
      workspace_id: toPublicId("workspace", workspaceA),
      connection_id: toPublicId("connection", connectionId),
      provider: "google_drive",
      data_source_id: dataSourceId,
      credential_id: toPublicId("credential", credentialId),
    }),
  });
  expect(response.status).toBe(200);
}

const query = (workspaceId = workspaceA) =>
  `workspace_id=${toPublicId("workspace", workspaceId)}&connection_id=${toPublicId("connection", connectionId)}`;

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

/** Runs both workers, as the service does, until `until` resolves: a synced connector's cycles go on meanwhile. */
async function running<T>(connectors: Connectors, until: () => Promise<T>): Promise<T> {
  const upsertWorker = await upsertWorkerFor(env, connectors.deps);
  const syncWorker = await syncWorkerFor(env, connectors.deps);
  return upsertWorker.runUntil(() => syncWorker.runUntil(until));
}

/** A cycle every 200 ms: a test sees one go by without waiting the 5 minutes of the configuration. */
const FAST_CYCLE_MS = 200;

/** The Owner selects `rootIds`, and the sync runs to its end. */
async function selectAndSync(connectors: Connectors, rootIds: string[]) {
  const response = await select(connectors, rootIds);
  return { response, histories: await settle(connectors) };
}

/**
 * The Owner selects `rootIds`, and the initial load ends, inside `running`: a test of the cycles keeps the workers
 * running from the selection to its end. Workers stopped while the synced connector's cycles go on can be handed one of
 * its activities as they stop; Temporal then waits for that task's timeout, and the cycles with it.
 */
async function selectAndLoad(connectors: Connectors, rootIds: string[]): Promise<void> {
  expect((await select(connectors, rootIds)).status).toBe(202);
  await settled(connectors);
}

/** Resolves once a cycle stands at its start, its list of changes held (`FakeDrive.holdChanges`). */
const cycleHeld = () => expect.poll(() => drive.heldChanges, { timeout: 30_000, interval: 20 }).toBe(1);

const handbook = node(ACME_DRIVE.handbook);
const holidays = node(ACME_DRIVE.holidays);

// fails if: a supported file of the selected folder or of a folder under it does not reach the Core, or its parents
// do not go up the chain of folders to the selected one
it("selecting a folder indexes the supported files in it and in its subfolders, with parents up the chain of folders", async () => {
  const service = connectors();
  await ensureConnector(service);

  const { response } = await selectAndSync(service, [handbook]);

  expect(response.status).toBe(202);
  expect(core.search("30 days of vacation")).toEqual([
    { document_id: node(ACME_DRIVE.vacation), kind: "file", parents: [node(ACME_DRIVE.vacation), handbook] },
  ]);
  expect(core.search("parking badge")).toEqual([
    { document_id: node(ACME_DRIVE.parking), kind: "file", parents: [node(ACME_DRIVE.parking), handbook] },
  ]);
  const underHolidays = [node(ACME_DRIVE.offsite), holidays, handbook];
  expect(core.search("offsite is in Gramado")).toEqual([
    { document_id: node(ACME_DRIVE.offsite), kind: "file", parents: underHolidays },
  ]);
  for (const [words, id] of [
    ["dental plan covers orthodontics", ACME_DRIVE.benefits],
    ["source code in escrow", ACME_DRIVE.contract],
    ["shadow a support shift", ACME_DRIVE.onboarding],
    ["Person: Carla Mendes", ACME_DRIVE.desks],
  ] as const) {
    expect(core.search(words)).toEqual([
      { document_id: node(id), kind: "file", parents: [node(id), holidays, handbook] },
    ]);
  }
  expect(core.kept.map(({ document_id, kind, title }) => ({ document_id, kind, title }))).toContainEqual({
    document_id: holidays,
    kind: "folder",
    title: "Holidays",
  });
  expect(core.search("board approved")).toEqual([]);
  expect(core.search("vacation policy")).not.toContainEqual(
    expect.objectContaining({ document_id: node(ACME_DRIVE.oldPolicy) }),
  );
  expect(core.kept.every((document) => document.data_source_id === dataSourceId)).toBe(true);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 11, truncated: 0, failed: 0 });
});

// fails if: a Google Doc, a Slides or a tab of a Sheet is not searchable by what only it says, or the second tab of a
// Sheet is left out or loses the name of its tab
it("a Google Doc, a Slides and both tabs of a Sheet are searchable by what only they say", async () => {
  const service = connectors();
  await ensureConnector(service);

  await selectAndSync(service, [handbook]);

  const under = (id: string, ...folders: string[]) => [
    { document_id: node(id), kind: "file", parents: [node(id), ...folders] },
  ];
  expect(core.search("carry over to the next year")).toEqual(under(ACME_DRIVE.vacation, handbook));
  expect(core.search("closes on December 24")).toEqual(under(ACME_DRIVE.calendar, holidays, handbook));
  expect(core.search("Manager: Bruno Lima")).toEqual(under(ACME_DRIVE.offices, holidays, handbook));
  expect(core.search("Amount: 1200")).toEqual(under(ACME_DRIVE.offices, holidays, handbook));
  const sheet = core.kept.find((document) => document.document_id === node(ACME_DRIVE.offices));
  expect(sheet?.sections.map((section) => section.prefix).filter(Boolean)).toEqual([
    "Offices: City | Manager",
    "Budget: Item | Amount",
  ]);
  expect(core.search("Vacation policy")[0]).toMatchObject({ document_id: node(ACME_DRIVE.vacation) });
});

// fails if: an image, an audio, code or a file past 50 MB is indexed, or is missing from the count of the skipped by
// its reason
it("images, audio, code and files past 50 MB are not indexed and are counted as skipped, by reason", async () => {
  const service = connectors();
  await ensureConnector(service);

  await selectAndSync(service, [handbook]);

  const kept = core.kept.map((document) => document.document_id);
  for (const id of [ACME_DRIVE.photo, ACME_DRIVE.allHands, ACME_DRIVE.deploy, ACME_DRIVE.scan]) {
    expect(kept).not.toContain(node(id));
  }
  expect(drive.calls).not.toContain(`GET /drive/v3/files/${ACME_DRIVE.scan}`);
  expect(await readSync(service)).toMatchObject({
    status: "synced",
    documents: 11,
    failed: 0,
    skipped: { unsupported_type: 3, too_large: 1 },
  });
});

// fails if: the roots are not the folders at the top of My Drive, those shared with the account and its shared
// drives, or a folder that is not a root is selected
it("lists the folders of My Drive, those shared with the account and the shared drives, and refuses another root", async () => {
  const service = connectors();
  await ensureConnector(service);

  const listed = await service.app.request(`/v1/connectors/roots?${query()}`, { headers: auth });
  const refused = await select(service, [holidays]);

  expect(ConnectorsContract.RootListResponse.parse(await listed.json())).toEqual({
    roots: [
      { node_id: node(ACME_DRIVE.board), kind: "folder", title: "Board", selected: false },
      { node_id: node(ACME_DRIVE.engineering), kind: "shared_drive", title: "Engineering", selected: false },
      { node_id: handbook, kind: "folder", title: "Handbook", selected: false },
      { node_id: node(ACME_DRIVE.partners), kind: "folder", title: "Partners", selected: false },
    ],
    // #318: Drive's roots are read on each request.
    read_at: expect.any(String),
    reading: false,
  });
  expect(refused.status).toBe(422);
  expect(await refused.json()).toMatchObject({ code: "root_not_found" });
  expect(service.started.syncs).toEqual([]);
});

// fails if: the choice of what to sync cannot open a folder or a shared drive to see the folders in it, lists a file
// there, or another workspace reads them through this connector (#298)
it("opens a folder or a shared drive into the folders it holds, and only for its workspace", async () => {
  const service = connectors();
  await ensureConnector(service);
  const children = (nodeId: string, kind: string, workspace = workspaceA) =>
    service.app.request(`/v1/connectors/children?${query(workspace)}&node_id=${nodeId}&kind=${kind}`, {
      headers: auth,
    });

  const inHandbook = await children(handbook, "folder");
  const inEngineering = await children(node(ACME_DRIVE.engineering), "shared_drive");
  const other = await children(handbook, "folder", workspaceB);

  expect([inHandbook.status, inEngineering.status, other.status]).toEqual([200, 200, 404]);
  expect(ConnectorsContract.ChildListResponse.parse(await inHandbook.json())).toEqual({
    children: [{ node_id: holidays, kind: "folder", title: "Holidays" }],
  });
  expect(ConnectorsContract.ChildListResponse.parse(await inEngineering.json())).toEqual({
    children: [{ node_id: node(ACME_DRIVE.runbooks), kind: "folder", title: "Runbooks" }],
  });
});

// fails if: a shared drive or a folder shared with the account is not read, or its files lack it in their parents
it("selecting a shared drive and a folder shared with the account indexes what is in them", async () => {
  const service = connectors();
  await ensureConnector(service);
  const engineering = node(ACME_DRIVE.engineering);
  const partners = node(ACME_DRIVE.partners);

  await selectAndSync(service, [engineering, partners]);

  expect(core.search("two failed deploys")).toEqual([
    {
      document_id: node(ACME_DRIVE.onCall),
      kind: "file",
      parents: [node(ACME_DRIVE.onCall), node(ACME_DRIVE.runbooks), engineering],
    },
  ]);
  expect(core.search("10% discount")).toEqual([
    { document_id: node(ACME_DRIVE.partnerTerms), kind: "file", parents: [node(ACME_DRIVE.partnerTerms), partners] },
  ]);
  expect(core.kept.map(({ document_id, kind, title }) => ({ document_id, kind, title }))).toContainEqual({
    document_id: engineering,
    kind: "shared_drive",
    title: "Engineering",
  });
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 5, failed: 0 });
});

// fails if: another workspace reads the roots or the sync of this workspace's connector, or selects for it
it("another workspace does not read the roots nor the sync of the connector, nor selects for it", async () => {
  const service = connectors();
  await ensureConnector(service);

  const roots = await service.app.request(`/v1/connectors/roots?${query(workspaceB)}`, { headers: auth });
  const sync = await service.app.request(`/v1/connectors/sync?${query(workspaceB)}`, { headers: auth });
  const selected = await select(service, [handbook], workspaceB);

  expect([roots.status, sync.status, selected.status]).toEqual([404, 404, 404]);
  expect(drive.calls).toEqual([]);
});

// fails if: the sync says synced, or counts its documents, while they are still on the queue, or counts an upsert the
// Core refused as a document
it("the sync stays syncing while its documents wait on the queue, and ends with the counts of what the Core indexed", async () => {
  const service = connectors();
  await ensureConnector(service);
  core.failNext(1, 400);

  await select(service, [handbook]);
  const [syncId] = service.started.syncs;
  const handle = env.client.workflow.getHandle(syncWorkflowId(syncId ?? ""));
  const syncWorker = await syncWorkerFor(env, service.deps);
  // Only the sync's worker runs: its upserts stay queued until the queue's worker runs too.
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
  expect(service.started.upserts).toHaveLength(11);
  expect(await readSync(service)).toMatchObject({ status: "syncing", documents: 0, failed: 0 });
  await settle(service);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 10, failed: 1 });
});

// fails if: a refusal of Google for going too fast loses a file, or the sync does not wait what Google asks: the
// `Retry-After` when given, or else one second doubled at each refusal
it("a 429 or a 403 of quota delays the sync by what Google asks, or by a doubling wait, without losing a file", async () => {
  const service = connectors();
  await ensureConnector(service);
  expect((await select(service, [handbook])).status).toBe(202);
  drive.rateLimitNext(2, { retryAfterSeconds: 3 });

  await settle(service);
  drive.rateLimitNext(3, { status: 403 });
  const again = connectors();
  await selectAndSync(again, [handbook]);

  expect(service.driveWaits).toEqual([3_000, 3_000]);
  expect(again.driveWaits).toEqual([1_000, 2_000, 4_000]);
  expect(again.driveCalls.filter((call) => call === "drive:rate_limited")).toHaveLength(3);
  expect(await readSync(again)).toMatchObject({ status: "synced", documents: 11, failed: 0 });
});

// fails if: a wait longer than the client sleeps itself is not slept by the workflow before Google is called again
it("a wait longer than the client sleeps is slept by the workflow, durably, and loses no file", async () => {
  const service = connectors();
  service.deps.drive = testDeps({
    db,
    bucket,
    coreUrl: core.url,
    launcher: service.deps.launcher,
    driveUrl: drive.url,
    driveWaits: service.driveWaits,
    driveInlineWaitMs: 0,
  }).drive;
  await ensureConnector(service);
  expect((await select(service, [handbook])).status).toBe(202);
  drive.rateLimitNext(1, { retryAfterSeconds: 2 });

  const histories = await settle(service);

  expect(service.driveWaits).toEqual([]);
  expect(JSON.stringify(histories[0])).toContain("timerStartedEventAttributes");
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 11, failed: 0 });
});

// fails if: a Doc past what Google exports stops the sync or is not counted as skipped for its size, whether Google
// says so by the reason or only by the message
it.each(["reason", "message"] as const)(
  "a Doc past what Google exports, told by its %s, is skipped as too large, and the rest is indexed",
  async (body) => {
    const service = connectors();
    await ensureConnector(service);
    drive.tooLargeToExport(ACME_DRIVE.vacation, { body });

    await selectAndSync(service, [handbook]);

    expect(core.search("30 days of vacation")).toEqual([]);
    expect(await readSync(service)).toMatchObject({
      status: "synced",
      documents: 10,
      skipped: { unsupported_type: 3, too_large: 2 },
    });
  },
);

// fails if: a token Google refuses leaves the sync reading or synced, or ends it instead of the wait for a
// reconnection (#255), or is told as anything but the source unavailable
it("a token Google refuses pauses the sync until a reconnection, and the roots answer the source as unavailable", async () => {
  const service = connectors();
  await ensureConnector(service);
  expect((await select(service, [handbook])).status).toBe(202);
  const syncId = service.started.syncs.at(-1) ?? "";
  const handle = env.client.workflow.getHandle(syncWorkflowId(syncId));

  drive.refuseToken();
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

// fails if: a folder is listed across all drives, where Google may answer an incomplete search, so its files are lost
// while the sync says synced
it("a folder is listed in its own drive, so a search across all drives that Google leaves incomplete loses no file", async () => {
  const service = connectors();
  await ensureConnector(service);
  drive.incompleteSearchIn("allDrives");

  await selectAndSync(service, [handbook, node(ACME_DRIVE.engineering), node(ACME_DRIVE.partners)]);

  expect(core.search("30 days of vacation")).toEqual([
    { document_id: node(ACME_DRIVE.vacation), kind: "file", parents: [node(ACME_DRIVE.vacation), handbook] },
  ]);
  expect(core.search("two failed deploys")).toEqual([
    {
      document_id: node(ACME_DRIVE.onCall),
      kind: "file",
      parents: [node(ACME_DRIVE.onCall), node(ACME_DRIVE.runbooks), node(ACME_DRIVE.engineering)],
    },
  ]);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 16, failed: 0 });
});

// fails if: a list Google says is incomplete is taken as all there is, and the sync ends synced without what it left out
it("a list of a folder that Google says is incomplete ends the sync in error, not synced", async () => {
  const service = connectors();
  await ensureConnector(service);
  expect((await select(service, [handbook])).status).toBe(202);
  drive.incompleteSearchIn("user", "drive", "allDrives");

  await settle(service);

  expect(await readSync(service)).toMatchObject({ status: "error", error_code: "drive_incomplete_search" });
});

// A shared drive the account of `acme-drive.json` is not a member of.
const partnersDrive = "0APartnersDrive0000000Uk9PVA";

// fails if: a folder shared with the account from a shared drive it is not a member of is listed in that drive, which
// Google refuses with `teamDriveMembershipRequired`, and the sync ends synced without its files; or the corpus is not
// chosen by the drives the account is a member of, and every such folder costs a refused call
it("a folder shared from a shared drive the account is not a member of is listed across all drives, and its files are searchable", async () => {
  const service = connectors();
  await ensureConnector(service);
  drive.moveToDriveNotJoined(partnersDrive, ACME_DRIVE.partners, ACME_DRIVE.partnerTerms);
  const partners = node(ACME_DRIVE.partners);

  await selectAndSync(service, [partners]);

  expect(core.search("10% discount")).toEqual([
    { document_id: node(ACME_DRIVE.partnerTerms), kind: "file", parents: [node(ACME_DRIVE.partnerTerms), partners] },
  ]);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 2, failed: 0 });
  expect(service.driveCalls).not.toContain("drive:membership_required");
});

// fails if: the list across all drives of a folder of a shared drive the account is not a member of is taken as all
// there is when Google says it is incomplete
it("a folder of a shared drive the account is not a member of, listed incomplete across all drives, ends the sync in error", async () => {
  const service = connectors();
  await ensureConnector(service);
  drive.moveToDriveNotJoined(partnersDrive, ACME_DRIVE.partners, ACME_DRIVE.partnerTerms);
  drive.incompleteSearchIn("allDrives");

  await selectAndSync(service, [node(ACME_DRIVE.partners)]);

  expect(core.search("10% discount")).toEqual([]);
  expect(await readSync(service)).toMatchObject({ status: "error", error_code: "drive_incomplete_search" });
});

// fails if: a shared drive Google lists the account in but whose list it refuses with `teamDriveMembershipRequired`
// is taken as a folder not found, and the sync ends synced without its files
it("a list of a shared drive refused for membership is listed again across all drives, and loses no file", async () => {
  const service = connectors();
  await ensureConnector(service);
  drive.refuseMembershipOf(ACME_DRIVE.engineering);
  const engineering = node(ACME_DRIVE.engineering);

  await selectAndSync(service, [engineering]);

  expect(core.search("two failed deploys")).toEqual([
    {
      document_id: node(ACME_DRIVE.onCall),
      kind: "file",
      parents: [node(ACME_DRIVE.onCall), node(ACME_DRIVE.runbooks), engineering],
    },
  ]);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 3, failed: 0 });
});

// fails if: a refusal for membership past the first page of a shared drive's list, which another corpus cannot go on
// from, is taken as a folder not found and the sync ends synced without the rest of the list
it("a list of a shared drive refused for membership after its first page ends the sync in error, not synced", async () => {
  const service = connectors();
  await ensureConnector(service);
  for (const n of [1, 2, 3]) {
    drive.addDoc({
      id: `1Postmortem${n}00000000000doc`,
      name: `Postmortem ${n}`,
      parentId: ACME_DRIVE.engineering,
      driveId: ACME_DRIVE.engineering,
      markdown: `# Postmortem ${n}\n\nThe cache expired at noon.\n`,
    });
  }
  drive.refuseMembershipOf(ACME_DRIVE.engineering, { from: "next_pages" });

  await selectAndSync(service, [node(ACME_DRIVE.engineering)]);

  expect(await readSync(service)).toMatchObject({ status: "error", error_code: "drive_membership_required" });
});

// fails if: the Connection's token shows in a log line, in Temporal's history, in the Connectors' tables or answers
it("the token never shows in the logs, the workflows' history, the tables nor the answers", async () => {
  const service = connectors();
  await ensureConnector(service);

  const { response, histories } = await selectAndSync(service, [handbook]);
  const answers = [
    await response.text(),
    await (await service.app.request(`/v1/connectors/roots?${query()}`, { headers: auth })).text(),
    await (await service.app.request(`/v1/connectors/sync?${query()}`, { headers: auth })).text(),
  ];
  const tables = await db.$client.query(
    "select row_to_json(c)::text as row from connector c union all select row_to_json(n)::text from drive_node n",
  );

  expect(service.logs.length).toBeGreaterThan(0);
  expect(core.kept.length).toBe(11);
  for (const text of [
    ...service.logs,
    ...histories.map(historyText),
    ...answers,
    ...tables.rows.map((row) => row.row),
  ]) {
    expect(text).not.toContain("canary-drive-token");
  }
});

// #254: once synced, the connector keeps the Core up to date with Drive, cycle after cycle, by its changes.

// fails if: a file deleted in Drive stays in the search after the next cycle, or the state still counts it
it("a file deleted in Drive leaves the search in the next cycle", async () => {
  const service = connectors({ driveCycleMs: FAST_CYCLE_MS });
  await ensureConnector(service);

  await running(service, async () => {
    await selectAndLoad(service, [handbook]);
    expect(core.search("parking badge")).toHaveLength(1);
    drive.delete(ACME_DRIVE.parking);
    await expect.poll(() => core.removed, { timeout: 30_000, interval: 100 }).toEqual([node(ACME_DRIVE.parking)]);
  });

  expect(core.search("parking badge")).toEqual([]);
  expect(core.search("30 days of vacation")).toHaveLength(1);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 10, failed: 0 });
});

// fails if: a file whose upsert failed for the Core down stays failed until someone edits it in Drive, instead of going
// back to the Core in a cycle after the Core is back (#317)
it("files whose upserts failed with the Core down are indexed in a cycle after the Core is back", async () => {
  const service = connectors({ driveCycleMs: FAST_CYCLE_MS });
  await ensureConnector(service);
  core.upsertsDown();

  const failed = await running(service, async () => {
    await selectAndLoad(service, [handbook]);
    const state = await readSync(service);
    core.upsertsBack();
    await expect.poll(async () => (await readSync(service)).documents, { timeout: 30_000, interval: 100 }).toBe(11);
    return state;
  });

  expect(failed).toMatchObject({ status: "synced", documents: 0, failed: 11 });
  expect(core.search("30 days of vacation")).toHaveLength(1);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 11, failed: 0, delayed_code: null });
});

// fails if: Google down during the cycles past the batch's attempts ends the synced sync in error, and its cycles with
// it, instead of a delay that ends by itself once Google answers again (#317)
it("Google down during the cycles past the batch's attempts delays the synced sync, whose cycles go on once Google is back", async () => {
  const service = connectors({ driveCycleMs: FAST_CYCLE_MS, fastRetry: true });
  await ensureConnector(service);

  const delayed = await running(service, async () => {
    await selectAndLoad(service, [handbook]);
    drive.goDown();
    await expect
      .poll(async () => (await readSync(service)).delayed_code, { timeout: 30_000, interval: 50 })
      .toBe("drive_unavailable");
    const state = await readSync(service);
    drive.delete(ACME_DRIVE.parking);
    drive.comeBack();
    await expect.poll(() => core.removed, { timeout: 30_000, interval: 100 }).toEqual([node(ACME_DRIVE.parking)]);
    await expect.poll(async () => (await readSync(service)).delayed_code, { timeout: 10_000, interval: 50 }).toBeNull();
    return state;
  });

  const handle = env.client.workflow.getHandle(syncWorkflowId(service.started.syncs[0] ?? ""));
  expect(new Set(await failedActivities(handle))).toEqual(new Set(["findDriveChanges"]));
  expect(delayed).toMatchObject({
    status: "synced",
    error_code: null,
    delayed_code: "drive_unavailable",
    documents: 11,
  });
  expect(await readSync(service)).toMatchObject({
    status: "synced",
    error_code: null,
    delayed_code: null,
    delayed_since: null,
    documents: 10,
  });
});

// fails if: a reconnection while the sync is delayed waits for the delay's sleep, up to an hour, instead of taking the
// step again at once (#317)
it("a reconnection while the sync is delayed cuts the delay's sleep short, and the sync takes its step again at once", async () => {
  const service = connectors({ longDelay: true });
  await ensureConnector(service);
  expect((await select(service, [handbook])).status).toBe(202);
  drive.goDown();
  const syncId = service.started.syncs[0] ?? "";
  const handle = env.client.workflow.getHandle(syncWorkflowId(syncId));

  const delayed = await running(service, async () => {
    await expect
      .poll(async () => (await readSync(service)).delayed_code, { timeout: 30_000, interval: 50 })
      .toBe("drive_unavailable");
    const state = await readSync(service);
    // The delay is recorded before its wait's timer starts: a signal sent in between never meets the wait.
    await expect.poll(() => openTimers(handle), { timeout: 30_000, interval: 50 }).toBe(1);
    drive.comeBack();
    await realSyncLauncher.resume({ syncId });
    // The delay sleeps 10 minutes: the sync reaches synced well before only if the signal ended its sleep.
    await expect.poll(async () => (await readSync(service)).status, { timeout: 20_000, interval: 100 }).toBe("synced");
    return state;
  });

  expect(delayed).toMatchObject({ status: "syncing", delayed_code: "drive_unavailable" });
  expect(await canceledTimers(handle)).toBe(1);
  expect(await readSync(service)).toMatchObject({
    status: "synced",
    error_code: null,
    delayed_code: null,
    delayed_since: null,
    documents: 11,
  });
});

// fails if: a Connection removed while its sync is delayed keeps the sync waiting for the delay's sleep, up to an hour,
// or the sync asks Drive anything once the removal answered (#316)
it("removing the Connection while its sync is delayed cuts the delay's sleep short, and the sync ends without asking Drive", async () => {
  const service = connectors({ longDelay: true });
  await ensureConnector(service);
  expect((await select(service, [handbook])).status).toBe(202);
  drive.goDown();
  const syncId = service.started.syncs[0] ?? "";
  const handle = env.client.workflow.getHandle(syncWorkflowId(syncId));

  const { result, callsAfter } = await running(service, async () => {
    await expect
      .poll(async () => (await readSync(service)).delayed_code, { timeout: 30_000, interval: 50 })
      .toBe("drive_unavailable");
    // The delay is recorded before its wait's timer starts: a removal in between never meets the wait.
    await expect.poll(() => openTimers(handle), { timeout: 30_000, interval: 50 }).toBe(1);
    const removed = await service.app.request("/v1/connections/remove", {
      method: "POST",
      headers: json,
      body: JSON.stringify({
        workspace_id: toPublicId("workspace", workspaceA),
        connection_id: toPublicId("connection", connectionId),
        data_source_id: dataSourceId,
      }),
    });
    expect(removed.status).toBe(200);
    const callsAtRemoval = service.driveCalls.length;
    // The delay sleeps 10 minutes: the sync ends well before only if the removal ended its sleep.
    const ended = await Promise.race([
      handle.result(),
      new Promise<"still waiting">((resolve) => setTimeout(() => resolve("still waiting"), 20_000)),
    ]);
    return { result: ended, callsAfter: service.driveCalls.slice(callsAtRemoval) };
  });

  expect(result).toEqual({ status: "superseded" });
  expect(await canceledTimers(handle)).toBe(1);
  expect(callsAfter).toEqual([]);
});

/** The node ids of the documents the Core took out, in any order. */
const removedOf = () => [...core.removed].sort();

/** The files of Holidays the Core indexed: each one leaves with the folder. */
const indexedUnderHolidays = [
  ACME_DRIVE.calendar,
  ACME_DRIVE.offices,
  ACME_DRIVE.benefits,
  ACME_DRIVE.contract,
  ACME_DRIVE.onboarding,
  ACME_DRIVE.desks,
  ACME_DRIVE.offsite,
].map(node);

// fails if: a file in the trash or moved out of the selection stays in the search after the cycle, or a folder in the
// trash leaves the files it holds behind, though Drive's changes name the folder only
it("a file in the trash or moved out of the selection leaves the search in the cycle, and a trashed folder takes what it holds", async () => {
  const service = connectors({ driveCycleMs: FAST_CYCLE_MS });
  await ensureConnector(service);
  const gone = [node(ACME_DRIVE.vacation), node(ACME_DRIVE.parking), holidays, ...indexedUnderHolidays].sort();

  await running(service, async () => {
    await selectAndLoad(service, [handbook]);
    drive.trash(ACME_DRIVE.vacation);
    drive.move(ACME_DRIVE.parking, ACME_DRIVE.board);
    drive.trash(ACME_DRIVE.holidays);
    await expect.poll(removedOf, { timeout: 30_000, interval: 100 }).toEqual(gone);
  });

  expect(core.search("30 days of vacation")).toEqual([]);
  expect(core.search("parking badge")).toEqual([]);
  expect(core.search("offsite is in Gramado")).toEqual([]);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 1, failed: 0 });
});

// fails if: a file created in a subfolder of the selection after the initial load never reaches the Core, or reaches it
// out of the chain of folders, where a Collection of the selected folder does not find it
it("a file created in a selected subfolder is searchable after the next cycle, under its folders", async () => {
  const service = connectors({ driveCycleMs: FAST_CYCLE_MS });
  await ensureConnector(service);
  const leave = "1ParentalLeave000000000000doc";

  await running(service, async () => {
    await selectAndLoad(service, [handbook]);
    drive.addDoc({
      id: leave,
      name: "Parental leave",
      parentId: ACME_DRIVE.holidays,
      markdown: "Twenty weeks of leave.",
    });
    await expect
      .poll(() => core.search("twenty weeks"), { timeout: 30_000, interval: 100 })
      .toEqual([{ document_id: node(leave), kind: "file", parents: [node(leave), holidays, handbook] }]);
    await expect.poll(async () => (await readSync(service)).documents, { timeout: 10_000, interval: 50 }).toBe(12);
  });

  expect(await readSync(service)).toMatchObject({ status: "synced", failed: 0 });
});

// fails if: an edited file keeps its old text in the search, its new text never reaches the Core, or a cycle's history
// carries the text it read
it("an edited file has its new text in the search after the next cycle, and the old one is gone", async () => {
  const service = connectors({ driveCycleMs: FAST_CYCLE_MS });
  await ensureConnector(service);

  await running(service, async () => {
    await selectAndLoad(service, [handbook]);
    drive.editDoc(ACME_DRIVE.vacation, "Everyone gets canary-vacation-text 35 days off a year.");
    await expect
      .poll(() => core.search("35 days off"), { timeout: 30_000, interval: 100 })
      .toEqual([
        { document_id: node(ACME_DRIVE.vacation), kind: "file", parents: [node(ACME_DRIVE.vacation), handbook] },
      ]);
  });

  expect(core.search("30 days of vacation")).toEqual([]);
  const history = await env.client.workflow.getHandle(syncWorkflowId(service.started.syncs[0] ?? "")).fetchHistory();
  expect(historyText(history)).not.toContain("canary-vacation-text");
});

/** How many times the Doc or the Slides `id` was exported from Drive. */
const exportsOf = (id: string) => drive.calls.filter((call) => call === `GET /drive/v3/files/${id}/export`).length;

// fails if: a file moved to another folder of the selection keeps its old parents, or is exported again from Drive and
// sent with another text, which would make the Core embed it again
it("a file moved inside the selection is found under its new folder, with the same text and no new export", async () => {
  const service = connectors({ driveCycleMs: FAST_CYCLE_MS });
  await ensureConnector(service);
  const kept = () => core.kept.filter((document) => document.document_id === node(ACME_DRIVE.vacation));
  const moved = [node(ACME_DRIVE.vacation), holidays, handbook];
  let before: ReturnType<typeof kept> = [];

  await running(service, async () => {
    await selectAndLoad(service, [handbook]);
    before = kept();
    drive.move(ACME_DRIVE.vacation, ACME_DRIVE.holidays);
    await expect
      .poll(() => core.search("30 days of vacation"), { timeout: 30_000, interval: 100 })
      .toEqual([{ document_id: node(ACME_DRIVE.vacation), kind: "file", parents: moved }]);
  });

  expect(exportsOf(ACME_DRIVE.vacation)).toBe(1);
  expect(kept().map(({ title, sections }) => ({ title, sections }))).toEqual(
    [...before, ...before].map(({ title, sections }) => ({ title, sections })),
  );
});

// fails if: the files of a folder moved inside the selection keep the folder's old place in their parents, or are
// exported again
it("a folder moved inside the selection takes the files it holds to its new place, without exporting them again", async () => {
  const policies = "1Policies000000000000000folder";
  drive.addFolder({ id: policies, name: "Policies", parentId: ACME_DRIVE.handbook });
  const service = connectors({ driveCycleMs: FAST_CYCLE_MS });
  await ensureConnector(service);
  const place = [holidays, node(policies), handbook];

  await running(service, async () => {
    await selectAndLoad(service, [handbook]);
    drive.move(ACME_DRIVE.holidays, policies);
    await expect
      .poll(() => [...core.search("December 24"), ...core.search("offsite is in Gramado")], {
        timeout: 30_000,
        interval: 100,
      })
      .toEqual([
        { document_id: node(ACME_DRIVE.calendar), kind: "file", parents: [node(ACME_DRIVE.calendar), ...place] },
        { document_id: node(ACME_DRIVE.offsite), kind: "file", parents: [node(ACME_DRIVE.offsite), ...place] },
      ]);
  });

  expect(exportsOf(ACME_DRIVE.calendar)).toBe(1);
});

// fails if: the files of a folder that comes back to the selection, moved back or out of the trash, stay out of the
// search (Drive's changes name the folder only)
it.each(["moved back", "restored from the trash"] as const)(
  "the files of a folder %s come back to the search with it",
  async (how) => {
    const service = connectors({ driveCycleMs: FAST_CYCLE_MS });
    await ensureConnector(service);

    await running(service, async () => {
      await selectAndLoad(service, [handbook]);
      if (how === "moved back") drive.move(ACME_DRIVE.holidays, ACME_DRIVE.board);
      else drive.trash(ACME_DRIVE.holidays);
      await expect.poll(() => core.search("offsite is in Gramado"), { timeout: 30_000, interval: 100 }).toEqual([]);
      if (how === "moved back") drive.move(ACME_DRIVE.holidays, ACME_DRIVE.handbook);
      else drive.restore(ACME_DRIVE.holidays);
      await expect
        .poll(() => core.search("offsite is in Gramado"), { timeout: 30_000, interval: 100 })
        .toEqual([
          {
            document_id: node(ACME_DRIVE.offsite),
            kind: "file",
            parents: [node(ACME_DRIVE.offsite), holidays, handbook],
          },
        ]);
      await expect.poll(async () => (await readSync(service)).documents, { timeout: 10_000, interval: 50 }).toBe(11);
    });
  },
);

// fails if: a cursor Drive no longer takes stops the cycles, or the full read it calls for leaves behind a file deleted
// meanwhile, puts a document twice, or exports again a Doc that did not change
it("a cursor Drive no longer takes reads the selection again in full, without a document twice", async () => {
  const service = connectors({ driveCycleMs: FAST_CYCLE_MS });
  await ensureConnector(service);
  const leave = "1ParentalLeave000000000000doc";

  await running(service, async () => {
    await selectAndLoad(service, [handbook]);
    drive.expireChangeTokens();
    drive.delete(ACME_DRIVE.parking);
    drive.addDoc({
      id: leave,
      name: "Parental leave",
      parentId: ACME_DRIVE.holidays,
      markdown: "Twenty weeks of leave.",
    });
    await expect
      .poll(async () => [service.started.syncs.length, removedOf(), (await readSync(service)).status], {
        timeout: 30_000,
        interval: 100,
      })
      .toEqual([2, [node(ACME_DRIVE.parking)], "synced"]);
  });

  expect(core.search("twenty weeks")).toHaveLength(1);
  expect(exportsOf(ACME_DRIVE.vacation)).toBe(1);
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 11, failed: 0 });
});

// fails if: a cycle after the access token expired keeps the old token, so Google refuses it and the sync ends in error
// instead of reading with the token the vault renewed
it("a cycle after the access token expired reads Drive with the token the vault renewed", async () => {
  const service = connectors({ driveCycleMs: FAST_CYCLE_MS });
  await ensureConnector(service);

  await running(service, async () => {
    await selectAndLoad(service, [handbook]);
    // The vault renewed the token at Google's OAuth server, and Google takes only the new one.
    vault.renew(toPublicId("credential", credentialId), "ya29.renewed-drive-token-91d3");
    drive.renewToken("ya29.renewed-drive-token-91d3");
    drive.editDoc(ACME_DRIVE.vacation, "Everyone gets 35 days off a year.");
    await expect.poll(() => core.search("35 days off"), { timeout: 30_000, interval: 100 }).toHaveLength(1);
  });

  expect(service.driveCalls).not.toContain("drive:unauthorized");
  expect(await readSync(service)).toMatchObject({ status: "synced", error_code: null });
});

// fails if: a token Google refuses during the cycles ends the synced connector's sync in error, or its workflow,
// instead of pausing them, takes out of the search what was indexed, or the reconnection does not bring the cycles back
// to read what was edited meanwhile (#255)
it("a token Google refuses during the cycles pauses the synced sync, and reconnected its cycles read on", async () => {
  const service = connectors({ driveCycleMs: FAST_CYCLE_MS });
  await ensureConnector(service);

  await running(service, async () => {
    await selectAndLoad(service, [handbook]);
    const handle = env.client.workflow.getHandle(syncWorkflowId(service.started.syncs[0] ?? ""));
    drive.refuseToken();
    drive.editDoc(ACME_DRIVE.vacation, "Everyone gets 35 days off a year.");
    await expect
      .poll(async () => (await readSync(service)).connection_state, { timeout: 30_000, interval: 50 })
      .toBe("needs_reconnecting");
    expect(await readSync(service)).toMatchObject({
      reconnect_reason: "provider_unauthorized",
      status: "synced",
      error_code: null,
      documents: 11,
    });
    expect((await handle.describe()).status.name).toBe("RUNNING");
    expect(core.search("30 days of vacation")).toHaveLength(1);
    expect(core.search("35 days off")).toEqual([]);

    drive.renewToken(DRIVE_TOKEN);
    const reconnected = await service.app.request("/v1/connectors/reconnected", {
      method: "POST",
      headers: json,
      body: JSON.stringify({
        workspace_id: toPublicId("workspace", workspaceA),
        connection_id: toPublicId("connection", connectionId),
        account_changed: false,
      }),
    });
    expect(reconnected.status).toBe(204);
    await expect.poll(() => core.search("35 days off").length, { timeout: 30_000, interval: 50 }).toBe(1);
  });

  expect(await readSync(service)).toMatchObject({ connection_state: "authorized", status: "synced", failed: 0 });
  expect(core.removed).toEqual([]);
});

// fails if: the documents of a folder the Owner no longer selects stay in the search
it("a folder the Owner no longer selects leaves the search, with what it holds", async () => {
  const board = node(ACME_DRIVE.board);
  const service = connectors({ driveCycleMs: FAST_CYCLE_MS });
  await ensureConnector(service);

  await running(service, async () => {
    await selectAndLoad(service, [handbook, board]);
    expect(core.search("board approved")).toHaveLength(1);
    await selectAndLoad(service, [board]);
  });

  expect(core.search("30 days of vacation")).toEqual([]);
  expect(core.search("offsite is in Gramado")).toEqual([]);
  expect(core.search("board approved")).toHaveLength(1);
  expect(removedOf()).toEqual(
    [handbook, holidays, node(ACME_DRIVE.vacation), node(ACME_DRIVE.parking), ...indexedUnderHolidays].sort(),
  );
  expect(await readSync(service)).toMatchObject({ status: "synced", documents: 2, failed: 0 });
});

// fails if: a cycle logs without its counts or its duration, or with a file's name (ADR-0014), or its lag behind Drive
// is not recorded
it("each cycle logs its counts and how long it took, without a name, and records its lag", async () => {
  const lags: number[] = [];
  const service = connectors({ driveCycleMs: FAST_CYCLE_MS });
  service.deps.recordDriveCycleLag = (lagMs) => lags.push(lagMs);
  await ensureConnector(service);
  const leave = "1ParentalLeave000000000000doc";
  const lines = () => service.logs.map((line) => z.record(z.string(), z.unknown()).parse(JSON.parse(line)));
  const cycles = () => lines().filter((line) => line.msg === "drive cycle finished");

  drive.holdChanges();
  await running(service, async () => {
    await selectAndLoad(service, [handbook]);
    // Drive changes while a cycle stands at its start: that cycle reads both changes, and no other cycle reads one.
    await cycleHeld();
    drive.addDoc({ id: leave, name: "Parental leave", parentId: ACME_DRIVE.holidays, markdown: "Twenty weeks." });
    drive.trash(ACME_DRIVE.parking);
    drive.releaseChanges().holdChanges();
    // The next cycle stands at its start: the one that read the changes logged its end.
    await cycleHeld();
    drive.releaseChanges();
  });

  expect(cycles().at(-1)).toMatchObject({
    workspaceId: toPublicId("workspace", workspaceA),
    connectionId: toPublicId("connection", connectionId),
    changes: 2,
    queued: 1,
    removed: 1,
  });
  expect(typeof cycles().at(-1)?.durationMs).toBe("number");
  expect(lags.length).toBeGreaterThan(0);
  expect(service.logs.join("\n")).not.toMatch(/Parental leave|Parking|Handbook/);
});

// fails if: a change in a shared drive the account is a member of is not read, because the cycle reads only the
// account's own changes, which hold the shared drives' files only once the account opened them
it("a file edited in a selected shared drive has its new text after the next cycle", async () => {
  const service = connectors({ driveCycleMs: FAST_CYCLE_MS });
  await ensureConnector(service);

  await running(service, async () => {
    await selectAndLoad(service, [node(ACME_DRIVE.engineering)]);
    drive.editDoc(ACME_DRIVE.onCall, "# On-call\n\nPage the on-call engineer after three failed deploys.\n");
    await expect.poll(() => core.search("three failed deploys"), { timeout: 30_000, interval: 100 }).toHaveLength(1);
  });

  expect(core.search("two failed deploys")).toEqual([]);
});
