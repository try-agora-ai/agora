import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { closeDb, type Db } from "../db/db.ts";
import type { Deps } from "../deps.ts";
import { removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { readConnectorSync } from "./connectors.ts";
import { finishNotionSync } from "./notion-sync.ts";
import { insertConnectorIfMissing, startConnectorSync } from "./sync.repo.ts";
import { delaySync, endSyncDelay } from "./sync-delay.ts";

// #317: a sync delayed by a failure that may resolve itself, as its workflow marks it and ends it: the state, the log
// lines and the metric. The workflow's part is in http/notion.int.test.ts and http/drive.int.test.ts.

const workspaceId = "0199e5c2-0000-7000-8000-0000000000a1";
const otherWorkspaceId = "0199e5c2-0000-7000-8000-0000000000a2";
const connectorId = "0199e5c2-0000-7000-8000-0000000000c1";
const syncId = "0199e5c2-0000-7000-8000-0000000000d1";
const newerSyncId = "0199e5c2-0000-7000-8000-0000000000d2";
const sync = { workspaceId, connectorId, syncId };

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

/** The Connectors at the time `now` says, with a Notion connector whose sync `syncId` is under way. */
async function service() {
  const logs: string[] = [];
  const delays: string[] = [];
  const now = { at: new Date("2026-10-24T10:00:00.000Z") };
  const deps: Deps = {
    ...testDeps({ db, bucket, coreUrl: "http://127.0.0.1:9", launcher: unusedLauncher, logs, delays }),
    clock: { now: () => now.at },
  };
  await insertConnectorIfMissing(db, {
    id: connectorId,
    workspaceId,
    provider: "notion",
    dataSourceId: "0199e5c2-0000-7000-8000-0000000000b1",
    credentialId: "0199e5c2-0000-7000-8000-0000000000e1",
    syncStatus: "not_started",
    createdAt: now.at,
  });
  await db.transaction((tx) =>
    startConnectorSync(tx, workspaceId, connectorId, { syncId, selection: ["notion-root"], now: now.at }),
  );
  const lines = () => logs.map((line) => z.record(z.string(), z.unknown()).parse(JSON.parse(line)));
  return { deps, delays, now, lines };
}

const unusedLauncher = {
  launch: () => Promise.reject(new Error("This test queues no upsert")),
  close: () => Promise.resolve(),
};

const delayOf = async (deps: Deps, workspace = workspaceId) => {
  const view = await readConnectorSync(deps, { workspaceId: workspace, connectorId });
  return view && { status: view.status, delayedCode: view.delayedCode, delayedSince: view.delayedSince };
};

// fails if: each try of a delayed sync logs and counts a new delay, or moves since when it is delayed, or its end does
// not say how long it lasted
it("a sync delayed twice logs and counts one delay since the first, and its end logs how long it lasted", async () => {
  const { deps, delays, now, lines } = await service();

  await delaySync(deps, { ...sync, code: "notion_unavailable" });
  now.at = new Date("2026-10-24T11:00:00.000Z");
  await delaySync(deps, { ...sync, code: "core_unavailable" });
  const delayed = await delayOf(deps);
  now.at = new Date("2026-10-24T11:30:00.000Z");
  await endSyncDelay(deps, sync);

  expect(delayed).toEqual({
    status: "syncing",
    delayedCode: "core_unavailable",
    delayedSince: new Date("2026-10-24T10:00:00.000Z"),
  });
  expect(await delayOf(deps)).toEqual({ status: "syncing", delayedCode: null, delayedSince: null });
  expect(delays).toEqual(["notion:notion_unavailable"]);
  expect(lines().filter((line) => line.msg === "sync delayed")).toEqual([
    expect.objectContaining({
      level: "warn",
      workspaceId: `workspace_${workspaceId}`,
      connectionId: `connection_${connectorId}`,
      syncId: `sync_${syncId}`,
      provider: "notion",
      code: "notion_unavailable",
    }),
  ]);
  expect(lines().filter((line) => line.msg === "sync no longer delayed")).toEqual([
    expect.objectContaining({ provider: "notion", code: "core_unavailable", delayedMs: 5_400_000 }),
  ]);
});

// fails if: a step that goes through on a sync no delay held logs an end of a delay that never began
it("the end of a delay on a sync that was not delayed changes and logs nothing", async () => {
  const { deps, lines } = await service();

  await endSyncDelay(deps, sync);

  expect(await delayOf(deps)).toEqual({ status: "syncing", delayedCode: null, delayedSince: null });
  expect(lines().filter((line) => String(line.msg).includes("delayed"))).toEqual([]);
});

// fails if: a sync a newer selection replaced marks the connector as delayed, though the newer sync is not
it("a delay of a sync a newer selection replaced changes nothing", async () => {
  const { deps, delays, now } = await service();
  await db.transaction((tx) =>
    startConnectorSync(tx, workspaceId, connectorId, { syncId: newerSyncId, selection: ["notion-root"], now: now.at }),
  );

  await delaySync(deps, { ...sync, code: "notion_unavailable" });

  expect(await delayOf(deps)).toEqual({ status: "syncing", delayedCode: null, delayedSince: null });
  expect(delays).toEqual([]);
});

// fails if: a delay reaches the connector of another workspace with the same ids
it("a delay asked for another workspace leaves the connector as it was", async () => {
  const { deps, delays } = await service();

  await delaySync(deps, { ...sync, workspaceId: otherWorkspaceId, code: "notion_unavailable" });

  expect(await delayOf(deps)).toEqual({ status: "syncing", delayedCode: null, delayedSince: null });
  expect(await delayOf(deps, otherWorkspaceId)).toBeUndefined();
  expect(delays).toEqual([]);
});

// fails if: a sync that ends, synced or in error, still shows the delay it had
it("a delayed sync that ends in error is no longer delayed", async () => {
  const { deps } = await service();
  await delaySync(deps, { ...sync, code: "notion_unavailable" });

  await finishNotionSync(deps, { ...sync, errorCode: "notion_query_incomplete" });

  expect(await delayOf(deps)).toEqual({ status: "error", delayedCode: null, delayedSince: null });
});
