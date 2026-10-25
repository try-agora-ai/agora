import { toPublicId } from "@agora/contracts";
import { afterAll, beforeAll, beforeEach, expect, it, onTestFinished } from "vitest";
import { createHttpCoreClient } from "../adapters/http-core-client.ts";
import { closeDb, type Db } from "../db/db.ts";
import type { Deps } from "../deps.ts";
import type { DriveApi } from "../ports/drive-api.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import type { UpsertWorkflowInput } from "../ports/upsert-launcher.ts";
import { CORE_TOKEN, removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { ACME_DRIVE, FakeDrive } from "../testing/fake-drive.ts";
import { FakeVault } from "../testing/fake-vault.ts";
import { HoldingProxy } from "../testing/holding-proxy.ts";
import { nextCoreVersion } from "../upserts/upserts.repo.ts";
import { failUpsert, payloadOfUpsert, recoverUpsertLaunches, sendUpsert } from "../upserts/upserts.ts";
import { reconnectConnector } from "./connection-state.ts";
import { listConnectorRoots } from "./connector-roots.ts";
import { selectConnectorRoots } from "./connector-selection.ts";
import { ensureConnector, readConnectorSync } from "./connectors.ts";
import { driveCursorsOf, driveNodesByNodeId } from "./drive.repo.ts";
import { newDriveSyncId, restartDriveSync, startDriveCursors } from "./drive-cursors.ts";
import { beginDriveCycle, findDriveChanges } from "./drive-cycle.ts";
import { pruneDriveSync, removeDriveBatch } from "./drive-removals.ts";
import { finishDriveSync, queuedDriveUpserts, syncDriveBatch } from "./drive-sync.ts";

// #254: the steps of a synced Google Drive connector's cycle, called one by one as the workflow calls them, so a test
// puts a newer selection, a second attempt, a held removal or a long wait exactly where it wants. The cases the reviews
// of #283, #286 and #287 found in the syncs of Notion and Drive.

const DRIVE_TOKEN = "ya29.drive-token-of-the-cycle-tests";
const workspaceId = "0199e5c2-0000-7000-8000-0000000000a1";
const otherWorkspaceId = "0199e5c2-0000-7000-8000-0000000000a2";
const connectorId = "0199e5c2-0000-7000-8000-0000000000c2";
const otherConnectorId = "0199e5c2-0000-7000-8000-0000000000c3";
const credentialId = "0199e5c2-0000-7000-8000-0000000000e2";
const dataSourceId = "0199e5c2-0000-7000-8000-0000000000b2";

const node = (id: string) => `gdrive-${id}`;
const handbook = node(ACME_DRIVE.handbook);
const vacation = node(ACME_DRIVE.vacation);
const holidays = node(ACME_DRIVE.holidays);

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
  // Two changes a page: a cycle reads its cursors page after page.
  drive = await new FakeDrive({ token: DRIVE_TOKEN, pageSize: 2 }).start();
  vault = await new FakeVault().start();
  for (const workspace of [workspaceId, otherWorkspaceId]) {
    vault.keep({
      workspaceId: toPublicId("workspace", workspace),
      credentialId: toPublicId("credential", credentialId),
      accessToken: DRIVE_TOKEN,
      status: "active",
    });
  }
  return async () => {
    await Promise.all([core.close(), drive.close(), vault.close()]);
    await closeDb(db);
  };
});
afterAll(() => removeTestBucket(bucket));

type Connector = { workspaceId: string; connectorId: string };
const ours: Connector = { workspaceId, connectorId };

/**
 * The Connectors with the fake Drive, Core and vault. The queue's workflow never runs: `deliver` sends what was put on
 * it to the Core, as the queue would. `launch` decides each launch, `wrap` puts a hook in front of Drive's API, and
 * `coreUrl` and `coreTimeoutMs` put the Core behind a proxy with a client that gives up sooner.
 */
async function service(
  options: {
    launch?: (input: UpsertWorkflowInput) => Promise<void>;
    wrap?: (api: DriveApi) => DriveApi;
    coreUrl?: string;
    coreTimeoutMs?: number;
    connector?: Connector;
  } = {},
) {
  const syncs: SyncWorkflowInput[] = [];
  const launched: UpsertWorkflowInput[] = [];
  const base = testDeps({
    db,
    bucket,
    coreUrl: core.url,
    vaultUrl: vault.url,
    driveUrl: drive.url,
    launcher: {
      launch: async (input) => {
        await options.launch?.(input);
        launched.push(input);
      },
      close: () => Promise.resolve(),
    },
    syncLauncher: {
      launch: async ({ provider: _, ...input }) => {
        syncs.push(input);
      },
      close: () => Promise.resolve(),
    },
    syncResumer: { resume: () => Promise.resolve() },
  });
  const wrap = options.wrap;
  const deps: Deps = {
    ...base,
    ...(wrap === undefined
      ? {}
      : { drive: (token: string, check: () => Promise<void>) => wrap(base.drive(token, check)) }),
    ...(options.coreUrl === undefined
      ? {}
      : {
          core: createHttpCoreClient({
            url: options.coreUrl,
            token: CORE_TOKEN,
            timeoutMs: options.coreTimeoutMs ?? 10_000,
          }),
        }),
  };
  const connector = options.connector ?? ours;
  await ensureConnector(deps, { ...connector, provider: "google_drive", dataSourceId, credentialId });
  /**
   * Sends to the Core every document put on the queue since the last call, as the queue's workflow would; `newestFirst`,
   * in the reverse order, as the queue may when an older attempt waits out its backoff (#288).
   */
  const deliver = async (order: "oldestFirst" | "newestFirst" = "oldestFirst") => {
    const taken = launched.splice(0);
    for (const upsert of order === "oldestFirst" ? taken : taken.reverse()) {
      const sent = await sendUpsert(deps, { workspaceId: upsert.workspaceId, upsertId: upsert.upsertId, attempt: 1 });
      expect(sent.ok).toBe(true);
    }
  };
  return { deps, syncs, launched, deliver, connector };
}

type Service = Awaited<ReturnType<typeof service>>;

/** The Owner selects `rootIds`; returns the sync it started. */
async function select({ deps, syncs, connector }: Service, rootIds: string[]): Promise<SyncWorkflowInput> {
  const selected = await selectConnectorRoots(deps, { ...connector, rootIds });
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

/** Takes out of the Core, batch after batch, every node waiting to leave it; returns how many the Core took out. */
async function removeAll(deps: Deps, sync: SyncWorkflowInput): Promise<number> {
  let after: string | null = null;
  let removed = 0;
  for (;;) {
    const batch = await removeDriveBatch(deps, { ...sync, after });
    if (!batch.ok || typeof batch.value === "string") throw new Error(`The removals stopped: ${JSON.stringify(batch)}`);
    removed += batch.value.removed;
    if (batch.value.next === null) return removed;
    after = batch.value.next;
  }
}

/** The Owner selects `rootIds`, and the sync's initial load runs to `synced`, its documents in the Core. */
async function load(service: Service, rootIds: string[]): Promise<SyncWorkflowInput> {
  const sync = await select(service, rootIds);
  expect(await startDriveCursors(service.deps, sync)).toEqual({ ok: true, value: "done" });
  expect(await drain(service.deps, sync)).toEqual({ ok: true, value: "done" });
  await service.deliver();
  expect(await pruneDriveSync(service.deps, sync)).toEqual({ removing: 0 });
  await finishDriveSync(service.deps, { ...sync, errorCode: null });
  return sync;
}

/** A cycle's look at Drive's changes: every cursor read to its end; returns each page's outcome. */
async function changes(deps: Deps, sync: SyncWorkflowInput) {
  expect(await beginDriveCycle(deps, sync)).not.toBe("superseded");
  const pages: unknown[] = [];
  let after: string | null = null;
  for (;;) {
    const page = await findDriveChanges(deps, { ...sync, after });
    pages.push(page.ok ? page.value : page.error);
    if (!page.ok || typeof page.value !== "object" || "waitMs" in page.value) return pages;
    if (page.value.ended) after = page.value.cursorId;
  }
}

/** A whole cycle: the changes, the removals, and the reads of what went back on the work list, all in the Core. */
async function cycle(service: Service, sync: SyncWorkflowInput): Promise<void> {
  await changes(service.deps, sync);
  await removeAll(service.deps, sync);
  expect(await drain(service.deps, sync)).toEqual({ ok: true, value: "done" });
  await service.deliver();
}

/** The connector's node of `nodeId`, whatever its sync or status. */
async function nodeOf(deps: Deps, nodeId: string, connector: Connector = ours) {
  const [found] = await driveNodesByNodeId(deps.db, connector.workspaceId, connector.connectorId, [nodeId]);
  return found;
}

/** A promise the test resolves itself: a barrier in front of a call to Drive. */
function gate() {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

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

// fails if: a cycle of an older sync, still reading Drive when the Owner selected again, writes what it read over the
// newer sync's connector, or moves a cursor that is no longer its own
it("a newer selection made while an older cycle reads Drive's changes keeps the older cycle from writing", async () => {
  let reselect: (() => Promise<void>) | undefined;
  const ownService = await service({
    wrap: (api) => ({
      ...api,
      changes: async (pageToken, driveId) => {
        const page = await api.changes(pageToken, driveId);
        const now = reselect;
        reselect = undefined;
        await now?.();
        return page;
      },
    }),
  });
  const older = await load(ownService, [handbook]);
  const [cursorBefore] = await driveCursorsOf(db, workspaceId, connectorId, older.syncId);
  drive.trash(ACME_DRIVE.vacation);
  reselect = async () => {
    await select(ownService, [handbook]);
  };

  expect(await beginDriveCycle(ownService.deps, older)).not.toBe("superseded");
  expect(await findDriveChanges(ownService.deps, { ...older, after: null })).toEqual({
    ok: true,
    value: "superseded",
  });

  expect((await nodeOf(ownService.deps, vacation))?.status).toBe("done");
  expect(await driveCursorsOf(db, workspaceId, connectorId, older.syncId)).toEqual([cursorBefore]);
});

// fails if: the cycle's check of its sync's ownership holds nothing, so a newer selection commits between that check
// and the cycle's writes
it("a newer selection waits for an older cycle that checked it owns the sync to end its writes", async () => {
  const ownService = await service();
  const older = await load(ownService, [handbook]);
  drive.trash(ACME_DRIVE.vacation);
  expect(await beginDriveCycle(ownService.deps, older)).not.toBe("superseded");

  // The barrier: a connection of the test holds the account's cursor, so the cycle stops at its write, past the check.
  const holder = await db.$client.connect();
  let raced: { page: Promise<unknown>; selection: Promise<SyncWorkflowInput>; selectionFirst: boolean };
  try {
    await holder.query("begin");
    await holder.query(
      "select id from drive_cursor where workspace_id = $1 and connector_id = $2 and drive_id is null for update",
      [workspaceId, connectorId],
    );
    const page = findDriveChanges(ownService.deps, { ...older, after: null });
    expect(await finishedBeforeWaiters(page, 1)).toBe(false);
    const selection = select(ownService, [handbook]);
    raced = { page, selection, selectionFirst: await finishedBeforeWaiters(selection, 2) };
  } finally {
    await holder.query("commit");
    holder.release();
  }
  await raced.page;
  await raced.selection;

  expect(raced.selectionFirst).toBe(false);
});

// fails if: the restart after a lost cursor checks that its sync owns the connector without holding it, so a newer
// selection commits between that check and the restart's write, and the restart puts the old selection back
it("a newer selection made while a restart after a lost cursor checks its sync is not undone by it", async () => {
  const ownService = await service();
  const older = await load(ownService, [handbook]);
  const newSyncId = newDriveSyncId(ownService.deps);

  // The barrier: a connection of the test holds the work list, so the restart stops past its check, before its write.
  const holder = await db.$client.connect();
  let raced: { restart: Promise<unknown>; selection: Promise<SyncWorkflowInput> };
  try {
    await holder.query("begin");
    await holder.query("lock table drive_node in access exclusive mode");
    const restart = restartDriveSync(ownService.deps, { ...older, newSyncId });
    expect(await finishedBeforeWaiters(restart, 1)).toBe(false);
    const selection = select(ownService, []);
    // The selection waits either for the restart to end, or, once committed, for the work list to count its documents.
    expect(await finishedBeforeWaiters(selection, 2)).toBe(false);
    raced = { restart, selection };
  } finally {
    await holder.query("commit");
    holder.release();
  }
  await raced.restart;
  await raced.selection;

  expect((await readConnectorSync(ownService.deps, ours))?.selection).toEqual([]);
});

/** The code Postgres gave a failure, found under the query's error that Drizzle wraps it in. */
function postgresCode(failure: unknown): string | undefined {
  if (typeof failure !== "object" || failure === null) return undefined;
  const inner = "cause" in failure ? postgresCode(failure.cause) : undefined;
  return inner ?? ("code" in failure && typeof failure.code === "string" ? failure.code : undefined);
}

/** How each operation ended: fulfilled, or the code Postgres gave its failure (`40P01` for a deadlock). */
const endings = async (operations: Promise<unknown>[]) =>
  (await Promise.allSettled(operations)).map((ending) =>
    ending.status === "fulfilled" ? "fulfilled" : (postgresCode(ending.reason) ?? String(ending.reason)),
  );

/** A connection of the test that holds what `lock` locks until `release`: the barrier of a race test (#293). */
async function holding(lock: string, values: unknown[]) {
  const holder = await db.$client.connect();
  await holder.query("begin");
  await holder.query(lock, values);
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    await holder.query("commit");
    holder.release();
  };
  onTestFinished(release);
  return { release };
}

// fails if: a page of changes puts a folder's files back on the work list in the order of the changes while a batch
// that read the folder puts them on it in the order of the listing, the two holding the connector's row shared, and
// Postgres aborts one as a deadlock (#293)
it("a page of changes and a batch that reads a folder whose files it puts back on the work list both end without a deadlock", async () => {
  const ownService = await service();
  const { deps } = ownService;
  const sync = await load(ownService, [handbook, node(ACME_DRIVE.board)]);
  drive.move(ACME_DRIVE.holidays, ACME_DRIVE.board);
  await changes(deps, sync);
  expect((await nodeOf(deps, holidays))?.status).toBe("pending");
  // The listing gives the calendar before the offices; the changes give the offices first.
  drive.move(ACME_DRIVE.offices, ACME_DRIVE.holidays);
  drive.move(ACME_DRIVE.calendar, ACME_DRIVE.holidays);

  // The barrier: the offices' node, so the page stops at it, and the batch, past the calendar, queues behind the page.
  const { release } = await holding(
    "select id from drive_node where workspace_id = $1 and connector_id = $2 and node_id = $3 for update",
    [workspaceId, connectorId, node(ACME_DRIVE.offices)],
  );
  const page = findDriveChanges(deps, { ...sync, after: null });
  await finishedBeforeWaiters(page, 1);
  const batch = syncDriveBatch(deps, sync);
  await finishedBeforeWaiters(batch, 2);
  await release();

  expect(await endings([page, batch])).toEqual(["fulfilled", "fulfilled"]);
});

// fails if: two attempts of the restart after a lost cursor at once both hold the connector's row shared and both write
// it after, and Postgres aborts one as a deadlock (#293)
it("two attempts at once of the restart after a lost cursor both end without a deadlock", async () => {
  const ownService = await service();
  const older = await load(ownService, [handbook]);
  const newSyncId = newDriveSyncId(ownService.deps);

  // The barrier: the connector's row held shared, as an owner's write held it, so the first attempt stops at its write.
  const { release } = await holding("select id from connector where workspace_id = $1 and id = $2 for share", [
    workspaceId,
    connectorId,
  ]);
  const first = restartDriveSync(ownService.deps, { ...older, newSyncId });
  await finishedBeforeWaiters(first, 1);
  const second = restartDriveSync(ownService.deps, { ...older, newSyncId });
  await finishedBeforeWaiters(second, 2);
  await release();

  expect(await endings([first, second])).toEqual(["fulfilled", "fulfilled"]);
  expect(await Promise.all([first, second])).toEqual(["restarted", "restarted"]);
  expect(ownService.syncs.map((each) => each.syncId)).toEqual([older.syncId, newSyncId, newSyncId]);
});

// fails if: an attempt of a cycle that read a page before another attempt moved the cursor past it still writes what
// the page said, so a file trashed since is put back on the work list and never leaves the search
it("an attempt that read a page of changes after a later attempt moved the cursor writes nothing", async () => {
  let held: { reached: () => void; opened: Promise<void> } | undefined;
  const reached = gate();
  const ownService = await service({
    wrap: (api) => ({
      ...api,
      changes: async (pageToken, driveId) => {
        const page = await api.changes(pageToken, driveId);
        const hold = held;
        held = undefined;
        if (hold) {
          hold.reached();
          await hold.opened;
        }
        return page;
      },
    }),
  });
  const sync = await load(ownService, [handbook]);
  drive.editDoc(ACME_DRIVE.vacation, "Everyone gets 35 days off a year.");
  expect(await beginDriveCycle(ownService.deps, sync)).not.toBe("superseded");
  const release = gate();
  held = { reached: reached.open, opened: release.opened };

  // The first attempt read the page of the edit and stops; a second one reads it again and goes on past the trash.
  const first = findDriveChanges(ownService.deps, { ...sync, after: null });
  await reached.opened;
  await cycle(ownService, sync);
  drive.trash(ACME_DRIVE.vacation);
  await changes(ownService.deps, sync);
  release.open();

  expect(await first).toMatchObject({ ok: true, value: { queued: 0 } });
  expect((await nodeOf(ownService.deps, vacation))?.status).toBe("removing");
  await removeAll(ownService.deps, sync);
  expect(core.search("35 days off")).toEqual([]);
});

// fails if: the document of a file moved inside the selection whose launch failed never reaches the Core, which keeps
// its old parents (#325: the sync goes on, and the recovery launches the upsert again)
it("a launch that fails for a file moved inside the selection is launched again by the recovery", async () => {
  let refusals = 0;
  const ownService = await service({
    launch: async () => {
      if (refusals-- > 0) throw new Error("Temporal refused the launch");
    },
  });
  const sync = await load(ownService, [handbook]);
  drive.move(ACME_DRIVE.vacation, ACME_DRIVE.holidays);
  await changes(ownService.deps, sync);

  refusals = 1;
  expect(await drain(ownService.deps, sync)).toEqual({ ok: true, value: "done" });
  await ownService.deliver();
  // The refused launch left the moved file's document on the queue, unlaunched: the Core still has its old parents.
  expect(core.search("30 days of vacation")).toEqual([
    { document_id: vacation, kind: "file", parents: [vacation, handbook] },
  ]);
  const deps = ownService.deps;
  expect(await recoverUpsertLaunches({ ...deps, clock: { now: () => new Date(Date.now() + 60_000) } })).toEqual({
    launched: 1,
    uncertain: 0,
  });
  await ownService.deliver();

  expect(core.search("30 days of vacation")).toEqual([
    { document_id: vacation, kind: "file", parents: [vacation, holidays, handbook] },
  ]);
});

// fails if: a cycle takes a cursor as read before its last page, so the changes past the first page wait a cycle more
// or are never read
it("a cycle reads every page of the changes before it takes the cursor as read", async () => {
  const ownService = await service();
  const sync = await load(ownService, [handbook]);
  const created = ["1NoteA", "1NoteB", "1NoteC", "1NoteD", "1NoteE"].map((id) => `${id}00000000000000000doc`);
  for (const id of created) {
    drive.addDoc({ id, name: id, parentId: ACME_DRIVE.holidays, markdown: `The text of ${id}.` });
  }

  const pages = await changes(ownService.deps, sync);

  const counted = (page: unknown) => typeof page === "object" && page !== null && "ended" in page && "queued" in page;
  expect(pages.map((page) => (counted(page) ? Reflect.get(Object(page), "ended") : page))).toEqual([
    false,
    false,
    true,
    "done",
  ]);
  expect(pages.map((page) => (counted(page) ? Reflect.get(Object(page), "queued") : 0))).toEqual([2, 2, 1, 0]);
});

// fails if: a page of changes Google gives without the token of the next page is taken as the list's end, so the
// changes past it are never read
it("a page of changes without the token of a next page is not taken as the end of the list", async () => {
  const ownService = await service();
  const sync = await load(ownService, [handbook]);
  const [before] = await driveCursorsOf(db, workspaceId, connectorId, sync.syncId);
  drive.editDoc(ACME_DRIVE.vacation, "Everyone gets 35 days off a year.");
  drive.dropChangeTokens();

  expect(await beginDriveCycle(ownService.deps, sync)).not.toBe("superseded");
  const page = await findDriveChanges(ownService.deps, { ...sync, after: null }).catch(() => "threw");

  expect(page).toEqual({ ok: false, error: { code: "drive_unavailable", retryable: true } });
  expect(await driveCursorsOf(db, workspaceId, connectorId, sync.syncId)).toEqual([before]);
});

// fails if: a Retry-After longer than what an activity waits is dropped, so the cycle calls Google again before it, or
// the page Google refused moves the cursor
it("a 429 on the changes that asks for 121 seconds hands the wait to the workflow, with the cursor where it was", async () => {
  const ownService = await service();
  const sync = await load(ownService, [handbook]);
  const [before] = await driveCursorsOf(db, workspaceId, connectorId, sync.syncId);
  drive.editDoc(ACME_DRIVE.vacation, "Everyone gets 35 days off a year.");
  drive.rateLimitNext(1, { retryAfterSeconds: 121 });

  expect(await beginDriveCycle(ownService.deps, sync)).not.toBe("superseded");
  expect(await findDriveChanges(ownService.deps, { ...sync, after: null })).toEqual({
    ok: true,
    value: { waitMs: 121_000 },
  });
  expect(await driveCursorsOf(db, workspaceId, connectorId, sync.syncId)).toEqual([before]);
});

// fails if: a change of a shared drive itself, which names no file, makes the whole page unreadable, so the cycle
// never reads the changes of the files past it
it("a change of a shared drive, which names no file, leaves the files' changes of its page to be read", async () => {
  const ownService = await service();
  const sync = await load(ownService, [handbook]);
  drive.renameSharedDrive(ACME_DRIVE.engineering);
  drive.editDoc(ACME_DRIVE.vacation, "Everyone gets 35 days off a year.");

  await expect(cycle(ownService, sync)).resolves.toBeUndefined();

  expect(core.search("35 days off")).toEqual([{ document_id: vacation, kind: "file", parents: [vacation, handbook] }]);
});

// fails if: a later change in the same cycle leaves a node already pending with the parents of an earlier one, so the
// document reaches the Core where the file no longer is
it("a file moved back between two pages of one cycle reaches the Core with the parents of the last move", async () => {
  const ownService = await service();
  const sync = await load(ownService, [handbook]);
  drive.move(ACME_DRIVE.vacation, ACME_DRIVE.holidays);
  for (const id of ["1NoteA00000000000000000doc", "1NoteB00000000000000000doc"]) {
    drive.addDoc({ id, name: id, parentId: ACME_DRIVE.handbook, markdown: `The text of ${id}.` });
  }
  expect(await beginDriveCycle(ownService.deps, sync)).not.toBe("superseded");
  const first = await findDriveChanges(ownService.deps, { ...sync, after: null });
  expect(first).toMatchObject({ ok: true, value: { ended: false, queued: 2 } });

  // Between the cycle's two pages the Owner moves the file back, and the second page says so.
  drive.move(ACME_DRIVE.vacation, ACME_DRIVE.handbook);
  expect(await findDriveChanges(ownService.deps, { ...sync, after: null })).toMatchObject({
    ok: true,
    value: { ended: true, queued: 2 },
  });
  expect(await drain(ownService.deps, sync)).toEqual({ ok: true, value: "done" });
  await ownService.deliver();

  expect(core.search("30 days of vacation")).toEqual([
    { document_id: vacation, kind: "file", parents: [vacation, handbook] },
  ]);
});

// fails if: a read that began with the parents of an earlier change stands for the node after a later change moved it,
// so the document reaches the Core where the file no longer is
it("a file moved back while a batch reads it is read again with the parents of the last move", async () => {
  let hold: (() => Promise<void>) | undefined;
  const ownService = await service({
    wrap: (api) => ({
      ...api,
      file: async (fileId) => {
        const now = hold;
        hold = undefined;
        await now?.();
        return api.file(fileId);
      },
    }),
  });
  const sync = await load(ownService, [handbook]);
  drive.move(ACME_DRIVE.vacation, ACME_DRIVE.holidays);
  await changes(ownService.deps, sync);

  hold = async () => {
    drive.move(ACME_DRIVE.vacation, ACME_DRIVE.handbook);
    await changes(ownService.deps, sync);
  };
  expect(await syncDriveBatch(ownService.deps, sync)).toEqual({ ok: true, value: "more" });
  expect(await drain(ownService.deps, sync)).toEqual({ ok: true, value: "done" });
  await ownService.deliver();

  expect(core.search("30 days of vacation")).toEqual([
    { document_id: vacation, kind: "file", parents: [vacation, handbook] },
  ]);
});

// fails if: a folder read again after a later move leaves what it holds, still pending from the read before, with the
// parents of that read, so its files reach the Core under the folder's old place
it("the files of a folder moved back before they were read reach the Core with the parents of the last move", async () => {
  const ownService = await service();
  const sync = await load(ownService, [handbook]);
  const archive = "1Archive0000000000000000folder";
  drive.addFolder({ id: archive, name: "Archive", parentId: ACME_DRIVE.handbook });
  drive.move(ACME_DRIVE.holidays, archive);
  await changes(ownService.deps, sync);
  // One batch reads the moved folder and puts what it holds on the work list, under Archive.
  expect(await syncDriveBatch(ownService.deps, sync)).toEqual({ ok: true, value: "more" });

  drive.move(ACME_DRIVE.holidays, ACME_DRIVE.handbook);
  await changes(ownService.deps, sync);
  expect(await drain(ownService.deps, sync)).toEqual({ ok: true, value: "done" });
  await ownService.deliver();

  expect(core.search("reopens on January 2")).toEqual([
    { document_id: node(ACME_DRIVE.calendar), kind: "file", parents: [node(ACME_DRIVE.calendar), holidays, handbook] },
  ]);
});

/** A proxy in front of the fake Core that holds its removals until the test releases them. */
async function holdingRemovals(): Promise<HoldingProxy> {
  return new HoldingProxy({ target: core.url, path: "/v1/documents/remove" }).start();
}

// fails if: a removal that reaches the Core after the file came back, put back and read, keeps it out of the search
it("a removal that answers after the file came back reads the file again", async () => {
  const proxy = await holdingRemovals();
  try {
    const ownService = await service({ coreUrl: proxy.url });
    const sync = await load(ownService, [handbook]);
    drive.trash(ACME_DRIVE.vacation);
    await changes(ownService.deps, sync);

    const removal = removeAll(ownService.deps, sync);
    await expect.poll(() => proxy.holding, { timeout: 5_000, interval: 10 }).toBe(1);
    drive.restore(ACME_DRIVE.vacation);
    await changes(ownService.deps, sync);
    expect(await drain(ownService.deps, sync)).toEqual({ ok: true, value: "done" });
    await ownService.deliver();
    await proxy.release();
    await removal;
    // #288: the Core refuses the older removal, and the page never leaves the search.
    expect(core.search("30 days of vacation")).toHaveLength(1);

    expect(await drain(ownService.deps, sync)).toEqual({ ok: true, value: "done" });
    await ownService.deliver();
    expect(core.search("30 days of vacation")).toHaveLength(1);
  } finally {
    await proxy.close();
  }
});

// fails if: a removal that never answered, and reaches the Core after the file came back and was read, keeps the file
// out of the search for good
it("a removal that never answered and reaches the Core after the read leaves the file in the search", async () => {
  const proxy = await holdingRemovals();
  try {
    const ownService = await service({ coreUrl: proxy.url, coreTimeoutMs: 300 });
    const sync = await load(ownService, [handbook]);
    drive.trash(ACME_DRIVE.vacation);
    await changes(ownService.deps, sync);

    expect(await removeDriveBatch(ownService.deps, { ...sync, after: null })).toEqual({
      ok: false,
      error: { code: "core_unavailable", retryable: true },
    });
    drive.restore(ACME_DRIVE.vacation);
    await cycle(ownService, sync);
    expect(core.search("30 days of vacation")).toHaveLength(1);
    await proxy.release();
    // #288: the Core refuses the older removal, and the page never leaves the search.
    expect(core.search("30 days of vacation")).toHaveLength(1);

    await cycle(ownService, sync);
    expect(core.search("30 days of vacation")).toHaveLength(1);
  } finally {
    await proxy.close();
  }
});

// fails if: a removal asked before the file came back, held on its way and reaching the Core after the newer read, takes
// the file out of the search, even until the next cycle (#288)
it("a removal that reaches the Core after the file came back and was read never takes it out of the search", async () => {
  const proxy = await holdingRemovals();
  try {
    const ownService = await service({ coreUrl: proxy.url, coreTimeoutMs: 300 });
    const sync = await load(ownService, [handbook]);
    drive.trash(ACME_DRIVE.vacation);
    await changes(ownService.deps, sync);
    expect(await removeDriveBatch(ownService.deps, { ...sync, after: null })).toEqual({
      ok: false,
      error: { code: "core_unavailable", retryable: true },
    });
    drive.restore(ACME_DRIVE.vacation);
    await cycle(ownService, sync);
    expect(core.search("30 days of vacation")).toHaveLength(1);

    await proxy.release();

    expect(core.search("30 days of vacation")).toHaveLength(1);
  } finally {
    await proxy.close();
  }
});

// fails if: a removal the Core answers as superseded counts as one that took the file out, and a file gone again, whose
// newer removal is still on its way, is left in the search with no pass to take it out (#288)
it("a removal answered as superseded leaves a file gone again to the next pass, which takes it out", async () => {
  const first = await holdingRemovals();
  const second = await holdingRemovals();
  try {
    const ownService = await service();
    const { deps } = ownService;
    const through = (proxy: HoldingProxy, timeoutMs: number): Deps => ({
      ...deps,
      core: createHttpCoreClient({ url: proxy.url, token: CORE_TOKEN, timeoutMs }),
    });
    const sync = await load(ownService, [handbook]);
    drive.trash(ACME_DRIVE.vacation);
    await changes(deps, sync);
    const removedFirst = removeDriveBatch(through(first, 10_000), { ...sync, after: null });
    await expect.poll(() => first.holding, { timeout: 5_000, interval: 10 }).toBe(1);
    drive.restore(ACME_DRIVE.vacation);
    await changes(deps, sync);
    expect(await drain(deps, sync)).toEqual({ ok: true, value: "done" });
    await ownService.deliver();
    drive.trash(ACME_DRIVE.vacation);
    await changes(deps, sync);
    expect(await removeDriveBatch(through(second, 300), { ...sync, after: null })).toMatchObject({ ok: false });

    await first.release();
    expect(await removedFirst).toMatchObject({ ok: true, value: { removed: 0 } });
    expect(core.search("30 days of vacation")).toHaveLength(1);
    await removeAll(deps, sync);

    expect(core.search("30 days of vacation")).toEqual([]);
    await second.release();
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
});

// fails if: the call to the Core that takes a file out is made inside the transaction that holds the connector, so a
// newer selection waits for the Core
it("a newer selection does not wait for a removal on its way to the Core", async () => {
  const proxy = await holdingRemovals();
  try {
    const ownService = await service({ coreUrl: proxy.url });
    const sync = await load(ownService, [handbook]);
    drive.trash(ACME_DRIVE.vacation);
    await changes(ownService.deps, sync);

    const removal = removeAll(ownService.deps, sync).catch(() => "superseded");
    await expect.poll(() => proxy.holding, { timeout: 5_000, interval: 10 }).toBe(1);
    let selected = false;
    const selection = select(ownService, [handbook]).then(() => {
      selected = true;
    });
    await expect.poll(() => selected, { timeout: 5_000, interval: 10 }).toBe(true);
    expect(proxy.holding).toBe(1);

    await proxy.release();
    await Promise.all([selection, removal]);
  } finally {
    await proxy.close();
  }
});

// fails if: a read that began before a removal of the file was asked stands for the read after it, so the file counts
// as read though its document may have reached the Core before the removal took it out
it("a read that began before a removal of its file was asked is read again after it", async () => {
  let hold: (() => Promise<void>) | undefined;
  const ownService = await service({
    wrap: (api) => ({
      ...api,
      file: async (fileId) => {
        const now = hold;
        hold = undefined;
        await now?.();
        return api.file(fileId);
      },
    }),
  });
  const sync = await load(ownService, [handbook]);
  drive.editDoc(ACME_DRIVE.vacation, "Everyone gets 35 days off a year.");
  await changes(ownService.deps, sync);

  // While the batch reads the edited file, the file goes to the trash, leaves the Core, and comes back.
  hold = async () => {
    drive.trash(ACME_DRIVE.vacation);
    await changes(ownService.deps, sync);
    await removeAll(ownService.deps, sync);
    drive.restore(ACME_DRIVE.vacation);
    await changes(ownService.deps, sync);
  };
  expect(await syncDriveBatch(ownService.deps, sync)).toEqual({ ok: true, value: "more" });

  expect((await nodeOf(ownService.deps, vacation))?.status).toBe("pending");
  expect(await drain(ownService.deps, sync)).toEqual({ ok: true, value: "done" });
  await ownService.deliver();
  expect(core.search("35 days off")).toHaveLength(1);
});

// fails if: a cycle of one workspace's connector reads or writes the nodes of another workspace's connector of the
// same Drive
it("a cycle of one workspace's connector leaves another workspace's connector as it was", async () => {
  const theirs = { workspaceId: otherWorkspaceId, connectorId: otherConnectorId };
  const ownService = await service();
  const otherService = await service({ connector: theirs });
  const sync = await load(ownService, [handbook]);
  await load(otherService, [handbook]);
  const theirsBefore = await readConnectorSync(otherService.deps, theirs);

  drive.trash(ACME_DRIVE.vacation);
  await changes(ownService.deps, sync);
  await removeAll(ownService.deps, sync);

  expect((await nodeOf(ownService.deps, vacation))?.status).toBe("removed");
  expect((await nodeOf(otherService.deps, vacation, theirs))?.status).toBe("done");
  expect(await readConnectorSync(otherService.deps, theirs)).toEqual(theirsBefore);
});

/**
 * #337: two attempts of a batch that read the Vacation policy in crossed order. The older reads it; the newer, started
 * past the older's deadline, takes a higher version and waits at its own read, so the older marks the node done first.
 * `newerReads` lets the newer read the file as it is then and put its upsert on the queue after the older's; it returns
 * that upsert. `during: "load"` crosses them in the initial load; `"cycle"`, in a cycle after it, on the file edited to
 * `text`. `wholeRead` lets the newer read the file and mark the node before the older goes on with its read.
 */
async function crossedReads(options: { during: "load" | "cycle"; text?: string; wholeRead?: boolean }) {
  const newerReading = gate();
  const newerMayRead = gate();
  let armed = options.during === "load";
  let reads = 0;
  let newer: Promise<unknown> | undefined;
  const ownService: Service = await service({
    wrap: (api) => ({
      ...api,
      file: async (fileId) => {
        if (armed && fileId === ACME_DRIVE.vacation) {
          reads += 1;
          if (reads === 1 && options.wholeRead === true) {
            expect(await syncDriveBatch(ownService.deps, sync)).toMatchObject({ ok: true });
          } else if (reads === 1) {
            // The older attempt reads the file; the newer one, past its deadline, starts and takes a higher version.
            newer = syncDriveBatch(ownService.deps, sync);
            await newerReading.opened;
          } else if (reads === 2 && options.wholeRead !== true) {
            newerReading.open();
            await newerMayRead.opened;
          }
        }
        return api.file(fileId);
      },
    }),
  });
  let sync: SyncWorkflowInput;
  if (options.during === "load") {
    sync = await select(ownService, [handbook]);
    expect(await startDriveCursors(ownService.deps, sync)).toEqual({ ok: true, value: "done" });
  } else {
    sync = await load(ownService, [handbook]);
    armed = true;
    drive.editDoc(ACME_DRIVE.vacation, options.text ?? "Everyone gets 35 days off a year.");
    await changes(ownService.deps, sync);
  }
  expect(await drain(ownService.deps, sync)).toEqual({ ok: true, value: "done" });
  const newerReads = async (): Promise<UpsertWorkflowInput> => {
    const before = ownService.launched.length;
    newerMayRead.open();
    expect(await newer).toMatchObject({ ok: true });
    expect(reads).toBe(2);
    // The newer attempt's work list starts at the file, so its first upsert is the file's.
    const upsert = ownService.launched[before];
    if (upsert === undefined) throw new Error("The newer attempt put nothing on the queue");
    return upsert;
  };
  return { ...ownService, sync, newerReads };
}

/** The Core gets `upsert` and applies it, but its answer is lost: the upsert stays on the queue for another attempt. */
async function lostAnswer({ deps, launched }: Service, upsert: UpsertWorkflowInput) {
  launched.splice(launched.indexOf(upsert), 1);
  const payload = await payloadOfUpsert(deps, workspaceId, upsert.upsertId);
  if (payload === undefined) throw new Error("The upsert has no payload");
  expect((await deps.core.upsertDocument(payload)).ok).toBe(true);
}

/** How many documents the Core holds now. */
const coreDocuments = () => new Set(core.kept.map((document) => document.document_id)).size;

// fails if: of two attempts of a batch that read the same file in crossed order, the older marking the node first and
// the newer reaching the Core first, the older's superseded upsert makes the file count as failed, though the Core has
// the newer version (#337)
it("two attempts of a batch that read a file in crossed order leave it counted as a document, not as failed", async () => {
  const crossed = await crossedReads({ during: "cycle" });
  await crossed.newerReads();
  // The newer upsert reaches the Core first, and the Core refuses the older one as superseded.
  await crossed.deliver("newestFirst");

  expect(core.search("35 days off")).toHaveLength(1);
  expect(await readConnectorSync(crossed.deps, ours)).toMatchObject({ documents: 11, failed: 0 });
});

// fails if: the sync's end does not wait for the newer write of a node whose own upsert the Core refused as superseded,
// so the initial load ends synced with that file counted neither as a document nor as failed (#337)
it("an initial load whose crossed file's newer write is still on the queue waits for it, and counts 11 of 11", async () => {
  const crossed = await crossedReads({ during: "load" });
  const newer = await crossed.newerReads();
  await lostAnswer(crossed, newer);
  await crossed.deliver();
  expect(coreDocuments()).toBe(11);

  expect(await queuedDriveUpserts(crossed.deps, crossed.sync)).toBe(1);
  expect((await sendUpsert(crossed.deps, { workspaceId, upsertId: newer.upsertId, attempt: 2 })).ok).toBe(true);
  expect(await queuedDriveUpserts(crossed.deps, crossed.sync)).toBe(0);
  expect(await readConnectorSync(crossed.deps, ours)).toMatchObject({ documents: 11, failed: 0 });
});

// fails if: a crossed file whose newer write ends failed counts neither as a document nor as failed (#337)
it("a crossed file whose newer write ends failed counts as failed", async () => {
  const crossed = await crossedReads({ during: "load" });
  const newer = await crossed.newerReads();
  await lostAnswer(crossed, newer);
  await crossed.deliver();
  // The queue gives up on the newer write, its answers lost each time.
  const failed = { workspaceId, upsertId: newer.upsertId, failureCode: "core_unavailable" };
  expect(await failUpsert(crossed.deps, failed)).toBeDefined();

  expect(await queuedDriveUpserts(crossed.deps, crossed.sync)).toBe(0);
  expect(await readConnectorSync(crossed.deps, ours)).toMatchObject({ documents: 10, failed: 1 });
});

// fails if: a crossed file counts as cut by the older read's text, which the Core refused, though the newer text the
// Core holds was not cut (#337)
it("a crossed file counts as cut by the read whose text the Core holds", async () => {
  const long = Array.from({ length: 21 }, (_, index) => `Paragraph ${index}. ${"vacation ".repeat(11_112)}`);
  const crossed = await crossedReads({ during: "cycle", text: long.join("\n\n") });
  drive.editDoc(ACME_DRIVE.vacation, "Everyone gets 35 days off a year.");
  await crossed.newerReads();
  await crossed.deliver("newestFirst");

  expect(core.search("35 days off")).toHaveLength(1);
  expect(await readConnectorSync(crossed.deps, ours)).toMatchObject({ documents: 11, truncated: 0, failed: 0 });
});

// fails if: a node on its way to the Core again counts by the last upsert of its document that ended, though the Core
// refused it as superseded, rather than by the newer one the Core holds (#337)
it("an edited file whose last ended upsert was refused as superseded still counts while its new text waits", async () => {
  const crossed = await crossedReads({ during: "cycle", wholeRead: true });
  // The newer upsert went on the queue first; the older one, after it, reaches the Core last and is refused.
  await crossed.deliver();
  drive.editDoc(ACME_DRIVE.vacation, "Everyone gets 40 days off a year.");
  await changes(crossed.deps, crossed.sync);
  expect(await drain(crossed.deps, crossed.sync)).toEqual({ ok: true, value: "done" });

  expect(await readConnectorSync(crossed.deps, ours)).toMatchObject({ documents: 11, failed: 0 });
});

/** Where the connector's Connection stands. */
const stateOf = async (deps: Deps) => {
  const sync = await readConnectorSync(deps, ours);
  return sync && { connectionState: sync.connectionState, reconnectReason: sync.reconnectReason };
};

/** An Owner reconnects the Connection with the same account, and Google takes its token again. */
async function reconnect(deps: Deps) {
  drive.renewToken(DRIVE_TOKEN);
  expect(await reconnectConnector(deps, ours)).toEqual({ ok: true });
}

// fails if: a token Google refuses in a cycle ends the synced connector's sync in error instead of pausing it, or the
// paused cycle asks the vault and Drive again or moves its cursor, or, reconnected, the cycle does not read what was
// edited meanwhile (#255)
it("a token Google refuses in a cycle pauses the sync, and reconnected the cycle reads what was edited", async () => {
  const ownService = await service();
  const sync = await load(ownService, [handbook]);
  const cursorsBefore = await driveCursorsOf(db, workspaceId, connectorId, sync.syncId);
  drive.editDoc(ACME_DRIVE.vacation, "Everyone gets 35 days off a year.");
  drive.refuseToken();

  expect(await beginDriveCycle(ownService.deps, sync)).not.toBe("superseded");
  expect(await findDriveChanges(ownService.deps, { ...sync, after: null })).toEqual({ ok: true, value: "paused" });
  expect(await stateOf(ownService.deps)).toEqual({
    connectionState: "needs_reconnecting",
    reconnectReason: "provider_unauthorized",
  });
  const reads = vault.reads;
  expect(await findDriveChanges(ownService.deps, { ...sync, after: null })).toEqual({ ok: true, value: "paused" });
  expect(vault.reads).toBe(reads);
  expect(await driveCursorsOf(db, workspaceId, connectorId, sync.syncId)).toEqual(cursorsBefore);
  expect(core.search("35 days off")).toEqual([]);

  await reconnect(ownService.deps);
  await cycle(ownService, sync);

  expect(core.search("35 days off")).toEqual([{ document_id: vacation, kind: "file", parents: [vacation, handbook] }]);
  expect(await stateOf(ownService.deps)).toEqual({ connectionState: "authorized", reconnectReason: null });
});

// fails if: a credential the vault no longer gives ends the cycle's sync in error instead of pausing it
it("a credential the vault no longer gives pauses the cycle, for the vault's reason", async () => {
  const ownService = await service();
  const sync = await load(ownService, [handbook]);
  vault.revoke(toPublicId("credential", credentialId));

  expect(await beginDriveCycle(ownService.deps, sync)).not.toBe("superseded");
  expect(await findDriveChanges(ownService.deps, { ...sync, after: null })).toEqual({ ok: true, value: "paused" });
  expect(await stateOf(ownService.deps)).toEqual({
    connectionState: "needs_reconnecting",
    reconnectReason: "credential_invalid",
  });
});

// fails if: a token Google refuses while the sync takes its cursors ends the sync in error instead of pausing it, or
// the paused step asks the vault again, or, reconnected, the sync does not take its cursors
it("a token Google refuses while the sync takes its cursors pauses it, and reconnected it takes them", async () => {
  const ownService = await service();
  const sync = await select(ownService, [handbook]);
  drive.refuseToken();

  expect(await startDriveCursors(ownService.deps, sync)).toEqual({ ok: true, value: "paused" });
  expect(await stateOf(ownService.deps)).toEqual({
    connectionState: "needs_reconnecting",
    reconnectReason: "provider_unauthorized",
  });
  const reads = vault.reads;
  expect(await startDriveCursors(ownService.deps, sync)).toEqual({ ok: true, value: "paused" });
  expect(vault.reads).toBe(reads);
  expect(await driveCursorsOf(db, workspaceId, connectorId, sync.syncId)).toEqual([]);

  await reconnect(ownService.deps);
  expect(await startDriveCursors(ownService.deps, sync)).toEqual({ ok: true, value: "done" });
  expect(await driveCursorsOf(db, workspaceId, connectorId, sync.syncId)).toHaveLength(1);
});

// fails if: the restart after a lost cursor locks the connector by its id alone, so one workspace's call with another
// workspace's connector and sync starts that connector's sync again
it("a restart after a lost cursor asked from one workspace leaves another workspace's connector as it was", async () => {
  const theirs = { workspaceId: otherWorkspaceId, connectorId: otherConnectorId };
  const ownService = await service();
  const otherService = await service({ connector: theirs });
  await load(ownService, [handbook]);
  const theirSync = await load(otherService, [handbook]);
  const theirsBefore = await readConnectorSync(otherService.deps, theirs);

  const restart = await restartDriveSync(ownService.deps, {
    ...theirSync,
    workspaceId,
    newSyncId: newDriveSyncId(ownService.deps),
  });

  expect(restart).toBe("superseded");
  expect(theirsBefore?.status).toBe("synced");
  expect(await readConnectorSync(otherService.deps, theirs)).toEqual(theirsBefore);
  expect(ownService.syncs).toHaveLength(1);
});

// fails if: the batch of removals of a connector that needs reconnecting takes a document out of the Core, which leaves
// the search while the Connection is paused, or, reconnected, does not take out what a cycle marked before (#255)
it("while the connector needs reconnecting, the removals a cycle marked wait, and reconnected they run", async () => {
  const ownService = await service();
  const sync = await load(ownService, [handbook]);
  drive.trash(ACME_DRIVE.vacation);
  await changes(ownService.deps, sync);
  drive.refuseToken();
  expect(await listConnectorRoots(ownService.deps, ours)).toEqual({ ok: false, error: { code: "source_unavailable" } });
  expect(await stateOf(ownService.deps)).toEqual({
    connectionState: "needs_reconnecting",
    reconnectReason: "provider_unauthorized",
  });

  expect(await removeDriveBatch(ownService.deps, { ...sync, after: null })).toEqual({ ok: true, value: "paused" });
  expect(core.removed).toEqual([]);
  expect(core.search("30 days of vacation")).toHaveLength(1);

  await reconnect(ownService.deps);
  expect(await removeAll(ownService.deps, sync)).toBe(1);

  expect(core.removed).toEqual([vacation]);
  expect(core.search("30 days of vacation")).toEqual([]);
});

// fails if: a removal of a connector that needs reconnecting takes a version from the sequence before it waits, rather
// than taking none until it is asked after the reconnection (#255, #288)
it("a removal that waits for a reconnection takes no version", async () => {
  const ownService = await service();
  const sync = await load(ownService, [handbook]);
  drive.trash(ACME_DRIVE.vacation);
  await changes(ownService.deps, sync);
  drive.refuseToken();
  expect(await listConnectorRoots(ownService.deps, ours)).toEqual({ ok: false, error: { code: "source_unavailable" } });
  const before = await nextCoreVersion(ownService.deps.db);

  expect(await removeDriveBatch(ownService.deps, { ...sync, after: null })).toEqual({ ok: true, value: "paused" });

  expect(await nextCoreVersion(ownService.deps.db)).toBe(before + 1);
  expect(core.removed).toEqual([]);
});

// fails if: a batch of removals that read the connector before it was paused asks the Core to take out the batch's
// next node once the connector needs reconnecting (#255)
it("a batch of removals stops at the node after the connector was paused, and reconnected it takes that one out", async () => {
  const proxy = await holdingRemovals();
  try {
    const ownService = await service({ coreUrl: proxy.url });
    const sync = await load(ownService, [handbook]);
    drive.trash(ACME_DRIVE.vacation);
    drive.trash(ACME_DRIVE.calendar);
    await changes(ownService.deps, sync);

    const batch = removeDriveBatch(ownService.deps, { ...sync, after: null });
    await expect.poll(() => proxy.holding, { timeout: 5_000, interval: 10 }).toBe(1);
    drive.refuseToken();
    expect(await listConnectorRoots(ownService.deps, ours)).toEqual({
      ok: false,
      error: { code: "source_unavailable" },
    });
    await proxy.release();

    expect(await batch).toEqual({ ok: true, value: "paused" });
    expect(core.removed).toHaveLength(1);
    expect(core.search("30 days of vacation").length + core.search("December 24").length).toBe(1);

    await reconnect(ownService.deps);
    const rest = removeAll(ownService.deps, sync);
    await expect.poll(() => proxy.holding, { timeout: 5_000, interval: 10 }).toBe(1);
    await proxy.release();
    expect(await rest).toBe(1);
    expect(core.search("30 days of vacation")).toEqual([]);
    expect(core.search("December 24")).toEqual([]);
  } finally {
    await proxy.close();
  }
});
