import { ConnectorsContract, toPublicId } from "@agora/contracts";
import type { WorkflowHandle } from "@temporalio/client";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import { createTemporalSyncLauncher } from "../adapters/temporal-sync-launcher.ts";
import { createTemporalUpsertLauncher } from "../adapters/temporal-upsert-launcher.ts";
import { closeDb, type Db } from "../db/db.ts";
import type { Deps, NotionCadence } from "../deps.ts";
import type { DriveApi } from "../ports/drive-api.ts";
import type { UpsertLauncher } from "../ports/upsert-launcher.ts";
import { syncWorkflowId, upsertWorkflowId } from "../queues.ts";
import { CORE_TOKEN, removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { ACME_DRIVE, FakeDrive } from "../testing/fake-drive.ts";
import { ACME, FakeNotion } from "../testing/fake-notion.ts";
import { FakeVault } from "../testing/fake-vault.ts";
import { firstTimer, historyText, startTemporal, syncWorkerFor, upsertWorkerFor } from "../testing/temporal.ts";
import { createApp } from "./app.ts";

// #255: a credential that stops working in the middle of a sync, through the Connectors' HTTP and the sync's workflow
// on the test Temporal: the connector needs reconnecting, the workflow waits with nothing more read, what was indexed
// stays searchable, and the reconnection the API tells lets the workflow read on from its work list.

const API_TOKEN = "token-the-api-uses-on-the-connectors-0000";
// Canaries that must not show anywhere but in the calls to the providers.
const OLD_TOKEN = "secret_canary-revoked-token-0b7e";
const NEW_TOKEN = "secret_canary-reconnected-token-5d21";
const auth = { authorization: `Bearer ${API_TOKEN}` };
const json = { ...auth, "content-type": "application/json" };

const workspaceId = "0199e5c2-0000-7000-8000-0000000000a1";
const connectionId = "0199e5c2-0000-7000-8000-0000000000c3";
const credentialId = "0199e5c2-0000-7000-8000-0000000000e3";
const dataSourceId = "datasource_0199e5c2-0000-7000-8000-0000000000b3";
const credential = toPublicId("credential", credentialId);
const key = {
  workspace_id: toPublicId("workspace", workspaceId),
  connection_id: toPublicId("connection", connectionId),
};

let env: TestWorkflowEnvironment;
let upsertLauncher: UpsertLauncher;
let syncs: ReturnType<typeof createTemporalSyncLauncher>;
let bucket: Awaited<ReturnType<typeof testBucket>>;
let db: Db;
let core: FakeCore;
let notion: FakeNotion;
let drive: FakeDrive;
let vault: FakeVault;
beforeAll(async () => {
  env = await startTemporal();
  const address = { address: env.address, namespace: env.namespace ?? "default" };
  upsertLauncher = createTemporalUpsertLauncher(address);
  syncs = createTemporalSyncLauncher(address);
  bucket = await testBucket();
});
beforeEach(async () => {
  db = testDb();
  core = await new FakeCore({ token: CORE_TOKEN, readsFiles: true }).start();
  notion = await new FakeNotion({ token: OLD_TOKEN, pageSize: 2 }).start();
  drive = await new FakeDrive({ token: OLD_TOKEN, pageSize: 3 }).start();
  vault = await new FakeVault().start();
  vault.keep({ workspaceId: key.workspace_id, credentialId: credential, accessToken: OLD_TOKEN, status: "active" });
  return async () => {
    await Promise.all([core.close(), notion.close(), drive.close(), vault.close()]);
    await closeDb(db);
  };
});
/** The syncs every test started: a synced Notion connector's workflow goes on with its cycles (#252), and ends with the test. */
const startedSyncs: string[] = [];
afterEach(async () => {
  for (const syncId of startedSyncs.splice(0)) {
    const handle = env.client.workflow.getHandle(syncWorkflowId(syncId));
    if ((await handle.describe()).status.name === "RUNNING") await handle.terminate("the test ended");
  }
});
afterAll(async () => {
  await removeTestBucket(bucket);
  await upsertLauncher?.close();
  await syncs?.close();
  await env?.teardown();
});

/**
 * The Connectors with the fakes, for a connector of `provider`, and the ids of every sync and upsert they started;
 * `wrapDrive` puts a hook in front of Drive's API, and `notionCadence` sets how often Notion's cycles run.
 */
function connectors(
  provider: "notion" | "google_drive",
  wrapDrive?: (api: DriveApi) => DriveApi,
  notionCadence?: NotionCadence,
) {
  const started: { syncs: string[]; upserts: string[] } = { syncs: [], upserts: [] };
  const logs: string[] = [];
  const base = testDeps({
    db,
    bucket,
    coreUrl: core.url,
    vaultUrl: vault.url,
    notionUrl: notion.url,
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
        await syncs.launch(input);
      },
      close: () => Promise.resolve(),
    },
    syncResumer: syncs,
    logs,
    ...(notionCadence === undefined ? {} : { notionCadence }),
  });
  const deps: Deps = wrapDrive === undefined ? base : { ...base, drive: (token) => wrapDrive(base.drive(token)) };
  return { app: createApp(deps, { apiToken: API_TOKEN }), deps, started, logs, provider };
}

type Connectors = ReturnType<typeof connectors>;

/** The connector is created and the Owner selects `rootIds`: the handle of the sync's workflow. */
async function selectRoots(service: Connectors, rootIds: string[]) {
  const created = await service.app.request("/v1/connectors", {
    method: "PUT",
    headers: json,
    body: JSON.stringify({
      ...key,
      provider: service.provider,
      data_source_id: dataSourceId,
      credential_id: credential,
    }),
  });
  expect(created.status).toBe(200);
  const selected = await service.app.request("/v1/connectors/selection", {
    method: "PUT",
    headers: json,
    body: JSON.stringify({ ...key, root_ids: rootIds }),
  });
  expect(selected.status).toBe(202);
  const syncId = service.started.syncs.at(-1);
  if (syncId === undefined) throw new Error("The selection started no sync");
  return env.client.workflow.getHandle(syncWorkflowId(syncId));
}

async function readSync({ app }: Connectors) {
  const response = await app.request(`/v1/connectors/sync?${new URLSearchParams(key)}`, { headers: auth });
  expect(response.status).toBe(200);
  return ConnectorsContract.SyncResponse.parse(await response.json());
}

/** The API tells the Connectors an Owner reconnected the Connection, with another account or the same. */
const reconnected = ({ app }: Connectors, accountChanged = false) =>
  app.request("/v1/connectors/reconnected", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ ...key, account_changed: accountChanged }),
  });

/**
 * Resolves once the sync's initial load ended, with how it ended: a Drive sync's workflow ends with it, and a Notion
 * sync's goes on with its cycles (#252), so its end is the sync's state leaving `syncing`.
 */
async function loadEnded(service: Connectors, handle: WorkflowHandle): Promise<unknown> {
  if (service.provider === "google_drive") return handle.result();
  await expect
    .poll(async () => (await readSync(service)).status, { timeout: 60_000, interval: 50 })
    .not.toBe("syncing");
  return { status: (await readSync(service)).status };
}

/** Waits for every upsert the sync put on the queue so far to end: the Core kept what it will keep of them. */
async function upsertsEnded(service: Connectors) {
  for (const upsertId of service.started.upserts) {
    await env.client.workflow.getHandle(upsertWorkflowId(upsertId)).result();
  }
}

/**
 * With the workers running: waits until the sync is waiting for the reconnection (its first timer is the wait of the
 * pause), runs `whilePaused`, and then waits for the sync's initial load and its upserts to end. A sync that ends without pausing
 * runs `whilePaused` at its end, whose assertions then tell what it did instead.
 */
async function pauseAndResume(
  service: Connectors,
  handle: WorkflowHandle,
  whilePaused: () => Promise<void>,
): Promise<unknown> {
  const upsertWorker = await upsertWorkerFor(env, service.deps);
  const syncWorker = await syncWorkerFor(env, service.deps);
  return upsertWorker.runUntil(() =>
    syncWorker.runUntil(async () => {
      let ended = false;
      const ending = loadEnded(service, handle).finally(() => {
        ended = true;
      });
      await firstTimer(handle, () => ended);
      await upsertsEnded(service);
      await whilePaused();
      const result = await ending;
      await upsertsEnded(service);
      return result;
    }),
  );
}

// fails if: a credential the vault no longer gives ends the sync or reads on, takes out of the search what was indexed,
// or, once reconnected, the sync does not go on from its work list or reads again, and sends to the Core again, what it
// had read before
it("a revoked credential pauses the Notion sync, keeps what was indexed, and the reconnection reads on from where it stopped", async () => {
  const service = connectors("notion");
  // The selection reads the credential once, and so does the first batch; the second batch finds it revoked.
  vault.revokeAfter(credential, 2);
  const handle = await selectRoots(service, [`notion-${ACME.handbook}`]);
  let paused: Awaited<ReturnType<typeof readSync>> | undefined;
  let searchablePaused: unknown;
  let keptPaused = 0;
  let runningPaused = "";

  const result = await pauseAndResume(service, handle, async () => {
    paused = await readSync(service);
    searchablePaused = core.search("30 days of vacation");
    keptPaused = core.kept.length;
    runningPaused = (await handle.describe()).status.name;
    vault.replace(credential, NEW_TOKEN);
    notion.acceptToken(NEW_TOKEN);
    expect((await reconnected(service)).status).toBe(204);
  });

  expect(paused).toMatchObject({
    connection_state: "needs_reconnecting",
    reconnect_reason: "credential_invalid",
    status: "syncing",
  });
  expect(runningPaused).toBe("RUNNING");
  expect(keptPaused).toBe(1);
  expect(searchablePaused).toEqual([
    { document_id: `notion-${ACME.handbook}`, kind: "page", parents: [`notion-${ACME.handbook}`] },
  ]);
  expect(result).toEqual({ status: "synced" });
  expect(await readSync(service)).toMatchObject({
    connection_state: "authorized",
    reconnect_reason: null,
    status: "synced",
    documents: 6,
    failed: 0,
  });
  // Each document reached the Core once: what was read before the pause was not read nor indexed again.
  expect(core.calls).toBe(6);
  expect(new Set(core.kept.map((document) => document.document_id)).size).toBe(6);
  const history = historyText(await handle.fetchHistory());
  expect(history).not.toContain("canary");
});

/** A cycle every second: a test sees one go by without waiting the 2 minutes of the configuration. */
const FAST_CYCLES: NotionCadence = { cycleMs: 1_000, sweepMs: 600_000 };

// fails if: a token Notion refuses in a cycle of a synced connector ends its sync in error, or its workflow, instead of
// pausing them, or the reconnection does not bring the cycles back to read what was edited meanwhile
it("a token Notion refuses in a cycle pauses the synced Notion sync, and reconnected its cycles read on", async () => {
  const service = connectors("notion", undefined, FAST_CYCLES);
  const upsertWorker = await upsertWorkerFor(env, service.deps);
  const syncWorker = await syncWorkerFor(env, service.deps);

  await upsertWorker.runUntil(() =>
    syncWorker.runUntil(async () => {
      const handle = await selectRoots(service, [`notion-${ACME.handbook}`]);
      expect(await loadEnded(service, handle)).toEqual({ status: "synced" });
      await upsertsEnded(service);
      notion.refuseToken();
      notion.editPage(ACME.holidays, ["The office closes on Carnival Monday."]);

      await expect
        .poll(async () => (await readSync(service)).connection_state, { timeout: 30_000, interval: 50 })
        .toBe("needs_reconnecting");
      expect(await readSync(service)).toMatchObject({ reconnect_reason: "provider_unauthorized", status: "synced" });
      expect((await handle.describe()).status.name).toBe("RUNNING");
      expect(core.search("Carnival Monday")).toEqual([]);

      vault.replace(credential, NEW_TOKEN);
      notion.acceptToken(NEW_TOKEN);
      expect((await reconnected(service)).status).toBe(204);
      await expect.poll(() => core.search("Carnival Monday").length, { timeout: 30_000, interval: 50 }).toBe(1);
    }),
  );

  expect(await readSync(service)).toMatchObject({ connection_state: "authorized", status: "synced", failed: 0 });
});

// fails if: a token Google refuses ends the Drive sync instead of pausing it, or, reconnected with another account, the
// sync indexes a file that account does not see
it("a token Google refuses pauses the Drive sync, and reconnected with another account it reads only what that account sees", async () => {
  let refused = false;
  const service = connectors("google_drive", (api) => ({
    ...api,
    file: (fileId) => {
      // Google stops taking the token at the sync's first read, the folder's own, before its files are listed.
      if (!refused) {
        refused = true;
        drive.refuseToken();
      }
      return api.file(fileId);
    },
  }));
  const handbook = `gdrive-${ACME_DRIVE.handbook}`;
  const handle = await selectRoots(service, [handbook]);
  let paused: Awaited<ReturnType<typeof readSync>> | undefined;

  const result = await pauseAndResume(service, handle, async () => {
    paused = await readSync(service);
    vault.replace(credential, NEW_TOKEN);
    drive.switchAccount(NEW_TOKEN, { unseen: [ACME_DRIVE.parking] });
    expect((await reconnected(service)).status).toBe(204);
  });

  expect(paused).toMatchObject({ connection_state: "needs_reconnecting", reconnect_reason: "provider_unauthorized" });
  expect(result).toEqual({ status: "synced" });
  expect(core.search("30 days of vacation")).toEqual([
    {
      document_id: `gdrive-${ACME_DRIVE.vacation}`,
      kind: "file",
      parents: [`gdrive-${ACME_DRIVE.vacation}`, handbook],
    },
  ]);
  // The folder was listed by the account of the reconnection, which does not see the file: it is not even read.
  expect(core.search("parking badge")).toEqual([]);
  expect(await readSync(service)).toMatchObject({ connection_state: "authorized", status: "synced", failed: 0 });
});

/** With the workers running, `run` and then every sync started so far ended, with their upserts: their results. */
async function untilSyncsEnd(service: Connectors, run: () => Promise<void>) {
  const upsertWorker = await upsertWorkerFor(env, service.deps);
  const syncWorker = await syncWorkerFor(env, service.deps);
  return upsertWorker.runUntil(() =>
    syncWorker.runUntil(async () => {
      await run();
      const results = [];
      for (const syncId of service.started.syncs) {
        results.push(await env.client.workflow.getHandle(syncWorkflowId(syncId)).result());
      }
      await upsertsEnded(service);
      return results;
    }),
  );
}

// fails if: a Drive connector reconnected with another account keeps what the old account read instead of loading the
// selection again with the new one, or one reconnected with the same account loads it again
it("a synced Drive reconnected with another account loads the selection again with it, and with the same one does not", async () => {
  const service = connectors("google_drive");
  const handbook = `gdrive-${ACME_DRIVE.handbook}`;
  const keptOf = (fileId: string) => core.kept.filter((document) => document.document_id === `gdrive-${fileId}`).length;

  const results = await untilSyncsEnd(service, async () => {
    const first = await selectRoots(service, [handbook]);
    await first.result();
    await upsertsEnded(service);
    expect((await reconnected(service, false)).status).toBe(204);
    expect(service.started.syncs).toHaveLength(1);
    vault.replace(credential, NEW_TOKEN);
    drive.switchAccount(NEW_TOKEN, { unseen: [ACME_DRIVE.parking] });
    expect((await reconnected(service, true)).status).toBe(204);
  });

  expect(results).toEqual([{ status: "synced" }, { status: "synced" }]);
  // The new account read the vacation policy again; it does not see the parking file, which #254's full load removes.
  expect([keptOf(ACME_DRIVE.vacation), keptOf(ACME_DRIVE.parking)]).toEqual([2, 1]);
  expect(await readSync(service)).toMatchObject({
    connection_state: "authorized",
    status: "synced",
    selection: [handbook],
  });
});

// fails if: a Drive connector authorized again by reading its roots, with the API's word of the reconnection lost on
// its way, goes on with what the old account read, though it cannot know the account did not change
it("a synced Drive whose reconnection word is lost loads the selection again once its roots read with the new token", async () => {
  const service = connectors("google_drive");
  const handbook = `gdrive-${ACME_DRIVE.handbook}`;
  const keptOf = (fileId: string) => core.kept.filter((document) => document.document_id === `gdrive-${fileId}`).length;
  const rootsRead = () => service.app.request(`/v1/connectors/roots?${new URLSearchParams(key)}`, { headers: auth });

  const results = await untilSyncsEnd(service, async () => {
    const first = await selectRoots(service, [handbook]);
    await first.result();
    await upsertsEnded(service);
    drive.refuseToken();
    expect((await rootsRead()).status).toBe(503);
    expect(await readSync(service)).toMatchObject({ connection_state: "needs_reconnecting" });
    vault.replace(credential, NEW_TOKEN);
    drive.switchAccount(NEW_TOKEN, { unseen: [ACME_DRIVE.parking] });
    expect((await rootsRead()).status).toBe(200);
  });

  expect(results).toEqual([{ status: "synced" }, { status: "synced" }]);
  expect([keptOf(ACME_DRIVE.vacation), keptOf(ACME_DRIVE.parking)]).toEqual([2, 1]);
  expect(await readSync(service)).toMatchObject({ connection_state: "authorized", status: "synced" });
});

// fails if: the reconnection of a Connection whose connector does not exist yet fails, or the route takes another body
it("a reconnection of a Connection without a connector yet is taken, and a malformed one is refused", async () => {
  const service = connectors("notion");

  const before = await reconnected(service);
  const malformed = await service.app.request("/v1/connectors/reconnected", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ workspace_id: key.workspace_id }),
  });
  const anonymous = await service.app.request("/v1/connectors/reconnected", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(key),
  });

  expect([before.status, malformed.status, anonymous.status]).toEqual([204, 400, 401]);
});
