import { ConnectorsContract, toPublicId } from "@agora/contracts";
import { shutdownTelemetry, startTelemetry } from "@agora/telemetry";
import { forgetTelemetry, startOtlpReceiver } from "@agora/telemetry/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createTemporalSyncLauncher } from "../adapters/temporal-sync-launcher.ts";
import { createTemporalUpsertLauncher } from "../adapters/temporal-upsert-launcher.ts";
import { loadConfig } from "../config.ts";
import { closeDb, type Db } from "../db/db.ts";
import type { RootsReader, SyncLauncher, SyncResumer } from "../ports/sync-launcher.ts";
import type { UpsertLauncher } from "../ports/upsert-launcher.ts";
import { rootsReadWorkflowId, syncWorkflowId } from "../queues.ts";
import { CORE_TOKEN, removeTestBucket, SYNC_RETRY, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { ACME, FakeNotion } from "../testing/fake-notion.ts";
import { FakeVault } from "../testing/fake-vault.ts";
import { startTemporal, syncWorkerFor, upsertWorkerFor } from "../testing/temporal.ts";
import { createApp } from "./app.ts";

// #571 (ADR-0085): the reads of Notion's roots run on a queue and a worker of their own, beside the syncs', so an Owner
// waiting for the tree in "Choose what to sync" never waits for a slot a sync of another connector holds.

const API_TOKEN = "token-the-api-uses-on-the-connectors-0000";
const NOTION_TOKEN = "secret_canary-notion-token-5f1e9d";
const auth = { authorization: `Bearer ${API_TOKEN}` };
const json = { ...auth, "content-type": "application/json" };
const credentialId = toPublicId("credential", "0199e5c2-0000-7000-8000-0000000000e1");
const dataSourceId = "datasource_0199e5c2-0000-7000-8000-0000000000b1";
const node = (id: string) => `notion-${id}`;

/** Two connectors, each of a workspace and a Connection of its own. */
const ADA = {
  workspace_id: toPublicId("workspace", "0199e5c2-0000-7000-8000-0000000000a1"),
  connection_id: toPublicId("connection", "0199e5c2-0000-7000-8000-0000000005c1"),
};
const BEA = {
  workspace_id: toPublicId("workspace", "0199e5c2-0000-7000-8000-0000000000a2"),
  connection_id: toPublicId("connection", "0199e5c2-0000-7000-8000-0000000005c2"),
};
type Key = typeof ADA;

let env: TestWorkflowEnvironment;
let upsertLauncher: UpsertLauncher;
let syncLauncher: SyncLauncher & RootsReader & SyncResumer;
let bucket: Awaited<ReturnType<typeof testBucket>>;
let db: Db;
let core: FakeCore;
let notion: FakeNotion;
let vault: FakeVault;
const started: string[] = [];
beforeAll(async () => {
  env = await startTemporal();
  const address = { address: env.address, namespace: env.namespace ?? "default" };
  upsertLauncher = createTemporalUpsertLauncher(address);
  syncLauncher = createTemporalSyncLauncher({ ...address, retry: SYNC_RETRY });
  bucket = await testBucket();
});
beforeEach(async () => {
  db = testDb();
  core = await new FakeCore({ token: CORE_TOKEN }).start();
  notion = await new FakeNotion({ token: NOTION_TOKEN }).start();
  vault = await new FakeVault().start();
  for (const key of [ADA, BEA]) {
    vault.keep({ workspaceId: key.workspace_id, credentialId, accessToken: NOTION_TOKEN, status: "active" });
  }
  return async () => {
    await Promise.all([core.close(), notion.close(), vault.close()]);
    await closeDb(db);
  };
});
afterEach(async () => {
  for (const workflowId of started.splice(0)) {
    const handle = env.client.workflow.getHandle(workflowId);
    if ((await handle.describe()).status.name === "RUNNING") await handle.terminate("the test ended");
  }
});
afterAll(async () => {
  await removeTestBucket(bucket);
  await upsertLauncher?.close();
  await syncLauncher?.close();
  await env?.teardown();
});

/** The Connectors on the fakes, reading the roots and syncing through Temporal, with a cycle every second. */
function connectors() {
  const deps = testDeps({
    db,
    bucket,
    coreUrl: core.url,
    vaultUrl: vault.url,
    notionUrl: notion.url,
    // A look at Notion held by the test is not given up on while the test waits for a read.
    notionTimeoutMs: 120_000,
    notionCadence: { cycleMs: 1_000, sweepMs: 600_000 },
    launcher: { launch: (input) => upsertLauncher.launch(input), close: () => Promise.resolve() },
    syncLauncher: {
      launch: async (input) => {
        started.push(syncWorkflowId(input.syncId));
        await syncLauncher.launch(input);
      },
      close: () => Promise.resolve(),
    },
    rootsReader: {
      read: async (input) => {
        started.push(rootsReadWorkflowId(input.readId));
        await syncLauncher.read(input);
      },
    },
  });
  const app = createApp(deps, { apiToken: API_TOKEN });
  const query = (key: Key) => `workspace_id=${key.workspace_id}&connection_id=${key.connection_id}`;
  const send = (path: string, method: string, body: object) =>
    app.request(path, { method, headers: json, body: JSON.stringify(body) });
  return {
    deps,
    create: async (key: Key) => {
      const body = { ...key, provider: "notion", data_source_id: dataSourceId, credential_id: credentialId };
      expect((await send("/v1/connectors", "PUT", body)).status).toBe(200);
    },
    roots: async (key: Key) =>
      ConnectorsContract.RootListResponse.parse(
        await (await app.request(`/v1/connectors/roots?${query(key)}`, { headers: auth })).json(),
      ),
    refresh: (key: Key) => send("/v1/connectors/roots/refresh", "POST", key),
    select: (key: Key, rootIds: string[]) => send("/v1/connectors/selection", "PUT", { ...key, root_ids: rootIds }),
    sync: async (key: Key) =>
      ConnectorsContract.SyncResponse.parse(
        await (await app.request(`/v1/connectors/sync?${query(key)}`, { headers: auth })).json(),
      ).status,
  };
}

type Connectors = ReturnType<typeof connectors>;

/** Resolves once a read of the connector's roots that began at `since` or later ended. */
async function rootsRead(service: Connectors, key: Key, since = new Date(0)): Promise<void> {
  await expect
    .poll(
      async () => {
        const listed = await service.roots(key);
        return !listed.reading && listed.read_at !== null && new Date(listed.read_at) >= since;
      },
      { timeout: 30_000, interval: 50 },
    )
    .toBe(true);
}

// fails if: the read of the roots waits behind the syncs: an Owner who connects Notion while the syncs of other
// connectors take every slot of their worker waits for the tree as long as those syncs last
it("the roots are read while the syncs of other connectors take every slot of their worker", async () => {
  const service = connectors();
  await service.create(ADA);
  await service.create(BEA);
  const upserts = await upsertWorkerFor(env, service.deps);
  const workers = await syncWorkerFor(env, service.deps);

  await upserts.runUntil(() =>
    workers.runUntil(async () => {
      for (const key of [ADA, BEA]) {
        await rootsRead(service, key);
        expect((await service.select(key, [node(ACME.handbook)])).status).toBe(202);
      }
      for (const key of [ADA, BEA]) {
        await expect.poll(() => service.sync(key), { timeout: 60_000, interval: 50 }).not.toBe("syncing");
      }
      // Each connector's cycle stands at its look at Notion: both slots of the syncs' worker are taken.
      notion.holdEditedSearches();
      try {
        await expect.poll(() => notion.heldEditedSearches, { timeout: 30_000, interval: 20 }).toBe(2);
        const requestedAt = new Date();
        expect((await service.refresh(ADA)).status).toBe(202);
        await rootsRead(service, ADA, requestedAt);
      } finally {
        notion.releaseEditedSearches();
      }
    }),
  );
});

// fails if: the service's run leaves the reads of the roots without a worker, or stopping it leaves a worker running
it("running the Connectors' workers reads the roots, and stopping them ends the run", async () => {
  const service = connectors();
  const workers = await syncWorkerFor(env, service.deps);
  const running = workers.run();

  await service.create(ADA);
  await rootsRead(service, ADA);
  workers.shutdown();

  await expect(running).resolves.toBeUndefined();
});

// fails if: a read of the roots goes untraced, its workflow or its activity, unlike the syncs' (ADR-0033)
it("a read of the roots is traced, its workflow and its activity", async () => {
  const receiver = await startOtlpReceiver();
  vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", receiver.endpoint);
  vi.stubEnv("OTEL_BSP_SCHEDULE_DELAY", "50");
  startTelemetry({ serviceName: "agora-connectors-test" });
  try {
    const service = connectors();
    const workers = await syncWorkerFor(env, service.deps);
    await workers.runUntil(async () => {
      await service.create(ADA);
      await rootsRead(service, ADA);
      // #819: the read is over when its activity is; the workflow's own span comes with its last task, after it, and a
      // worker shut down first never runs that task.
      for (const workflowId of started) await env.client.workflow.getHandle(workflowId).result();
    });
    await shutdownTelemetry(5_000);
    forgetTelemetry();

    const names = receiver.spans.map((span) => span.name);
    expect(names).toContain("RunWorkflow:notionRootsWorkflow");
    expect(names).toContain("RunActivity:readNotionRoots");
  } finally {
    vi.unstubAllEnvs();
    await receiver.close();
  }
});

const required = {
  CONNECTORS_DATABASE_URL: "postgres://agora:agora@localhost:5432/agora_connectors",
  CONNECTORS_API_TOKEN: "token-the-api-uses-on-the-connectors-0000",
  CONNECTORS_CORE_URL: "http://localhost:3100",
  CONNECTORS_CORE_TOKEN: "token-of-the-connectors-at-the-core-0000",
  CONNECTORS_S3_BUCKET: "agora-connectors",
  CONNECTORS_S3_ACCESS_KEY_ID: "agora",
  CONNECTORS_S3_SECRET_ACCESS_KEY: "agora-local-secret",
};

// fails if: the reads of the roots need a variable to run, or take a count of workers they cannot run
it.each([
  { value: undefined, concurrency: 2 },
  { value: "1", concurrency: 1 },
  { value: "50", concurrency: 50 },
  { value: "0", concurrency: "refused" },
  { value: "51", concurrency: "refused" },
  { value: "1.5", concurrency: "refused" },
])("CONNECTORS_ROOTS_CONCURRENCY $value runs $concurrency reads at a time", ({ value, concurrency }) => {
  const read = () => loadConfig(value === undefined ? required : { ...required, CONNECTORS_ROOTS_CONCURRENCY: value });
  if (concurrency === "refused") expect(read).toThrow("CONNECTORS_ROOTS_CONCURRENCY");
  else expect(read().roots.concurrency).toBe(concurrency);
});
