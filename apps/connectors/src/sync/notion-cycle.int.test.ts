import { toPublicId } from "@agora/contracts";
import { afterAll, beforeAll, beforeEach, expect, it, onTestFinished } from "vitest";
import { createHttpCoreClient } from "../adapters/http-core-client.ts";
import { closeDb, type Db } from "../db/db.ts";
import { notionNode } from "../db/schema.ts";
import type { Deps } from "../deps.ts";
import type { NotionApi } from "../ports/notion-api.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import type { UpsertWorkflowInput } from "../ports/upsert-launcher.ts";
import { CORE_TOKEN, removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { ACME, FakeNotion } from "../testing/fake-notion.ts";
import { FakeVault } from "../testing/fake-vault.ts";
import { HoldingProxy } from "../testing/holding-proxy.ts";
import { nextCoreVersion } from "../upserts/upserts.repo.ts";
import { FAILED_FOR_NOW, failUpsert, getDocumentUpsert, payloadOfUpsert, sendUpsert } from "../upserts/upserts.ts";
import { reconnectConnector } from "./connection-state.ts";
import { selectConnectorRoots } from "./connector-selection.ts";
import { ensureConnector, readConnectorSync } from "./connectors.ts";
import { findNotionChanges } from "./notion-cycle.ts";
import { sweepNotionBatch } from "./notion-sweep.ts";
import { queuedSyncUpserts, syncNotionBatch } from "./notion-sync.ts";
import { requeueFailedWrites } from "./sync.repo.ts";

// #252: the cycle's look at Notion, the sweep and the sync's batches, called one by one as the workflow calls them, so
// a test puts a newer selection, a document still on the queue or a second cycle exactly where it wants. The upserts
// reach the fake Core only when a test delivers them, as the queue's workflow would.

const NOTION_TOKEN = "secret_notion-token-of-the-cycle-tests";
const workspaceId = "0199e5c2-0000-7000-8000-0000000000a1";
const connectorId = "0199e5c2-0000-7000-8000-0000000000c1";
const credentialId = "0199e5c2-0000-7000-8000-0000000000e1";
const dataSourceId = "0199e5c2-0000-7000-8000-0000000000b1";

const node = (id: string) => `notion-${id}`;
const databaseNode = (id: string) => `notion-database-${id}`;
const UNDER_HANDBOOK = [ACME.handbook, ACME.holidays, ACME.regional, ACME.beta, ACME.designer]
  .map(node)
  .concat(databaseNode(ACME.tasks));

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
  core = await new FakeCore({ token: CORE_TOKEN }).start();
  notion = await new FakeNotion({ token: NOTION_TOKEN, pageSize: 2 }).start();
  vault = await new FakeVault().start();
  vault.keep({
    workspaceId: toPublicId("workspace", workspaceId),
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

/** The Connectors with the fakes; the upserts wait on `upserts` until `deliver` takes them to the Core. */
async function service(options: { wrap?: (api: NotionApi) => NotionApi } = {}) {
  const syncs: SyncWorkflowInput[] = [];
  const upserts: UpsertWorkflowInput[] = [];
  const base = testDeps({
    db,
    bucket,
    coreUrl: core.url,
    vaultUrl: vault.url,
    notionUrl: notion.url,
    launcher: {
      launch: async (input) => {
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
    syncResumer: { resume: () => Promise.resolve() },
  });
  const wrap = options.wrap;
  const deps: Deps = wrap === undefined ? base : { ...base, notion: (token, check) => wrap(base.notion(token, check)) };
  await ensureConnector(deps, { workspaceId, connectorId, provider: "notion", dataSourceId, credentialId });
  /**
   * Takes every upsert launched so far to the Core, as the queue's workflow does; `newestFirst`, in the reverse order,
   * as the queue may when an older attempt waits out its backoff (#288).
   */
  const deliver = async (order: "oldestFirst" | "newestFirst" = "oldestFirst") => {
    const launched = upserts.splice(0);
    for (const upsert of order === "oldestFirst" ? launched : launched.reverse()) {
      const sent = await sendUpsert(deps, { workspaceId, upsertId: upsert.upsertId, attempt: 1 });
      expect(sent.ok).toBe(true);
    }
  };
  return { deps, syncs, upserts, deliver };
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

/** One cycle as the workflow runs it: the look at Notion, then the work list emptied. */
async function cycle(deps: Deps, sync: SyncWorkflowInput) {
  const changes = await findNotionChanges(deps, sync);
  expect(changes.ok).toBe(true);
  return drain(deps, sync);
}

/**
 * Runs the sweep's batches from `after` to its end, as the workflow does, past the waits Notion asks for; returns how
 * many documents it took out.
 */
async function sweep(deps: Deps, sync: SyncWorkflowInput, from: string | null = null): Promise<number> {
  let after = from;
  let removed = 0;
  for (;;) {
    const swept = await sweepNotionBatch(deps, { ...sync, after });
    if (!swept.ok || typeof swept.value === "string") throw new Error(`The sweep stopped: ${JSON.stringify(swept)}`);
    removed += swept.value.removed;
    if ("waitMs" in swept.value) after = swept.value.after;
    else if (swept.value.next === null) return removed;
    else after = swept.value.next;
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

/** The Owner selected Handbook, and the Core indexed every page under it. */
async function synced() {
  const connectors = await service();
  const sync = await select(connectors.deps, connectors.syncs, [node(ACME.handbook)]);
  expect(await drain(connectors.deps, sync)).toEqual({ ok: true, value: "done" });
  await connectors.deliver();
  return { ...connectors, sync };
}

// fails if: the sweep takes out a document whose upsert is still on the queue, which then lands and brings it back for
// good, the node being marked as taken out
it("a page deleted while its document is still on the queue is taken out by the sweep after the Core indexed it", async () => {
  const { deps, sync, deliver } = await synced();
  notion.editPage(ACME.regional, ["Regional holidays move to Friday."]);
  expect(await cycle(deps, sync)).toEqual({ ok: true, value: "done" });
  expect(await upsertOf(deps, node(ACME.regional))).toBe("queued");

  notion.deletePage(ACME.regional);
  expect(await sweep(deps, sync)).toBe(0);
  await deliver();
  expect(core.search("Friday")).toHaveLength(1);
  expect(await sweep(deps, sync)).toBe(1);

  expect(core.search("Friday")).toEqual([]);
  expect(core.removed).toEqual([node(ACME.regional)]);
});

// fails if: the look at Notion of a sync a newer selection replaced writes the work list after the newer sync took it,
// so a page the newer sync put on its own list moves to the older one, which no one reads
it("a newer selection made while an older sync's cycle looks at Notion still reads every page under the root", async () => {
  let newer: SyncWorkflowInput | undefined;
  const connectors = await service({
    wrap: (api) => ({
      ...api,
      searchEditedPages: async (cursor) => {
        if (older !== undefined && newer === undefined) {
          // The Owner selects Handbook again, and the newer sync reads Handbook, while the older cycle looks at Notion.
          newer = await select(connectors.deps, connectors.syncs, [node(ACME.handbook)]);
          expect(await syncNotionBatch(connectors.deps, newer)).toEqual({ ok: true, value: "more" });
        }
        return api.searchEditedPages(cursor);
      },
    }),
  });
  let older: SyncWorkflowInput | undefined;
  const first = await select(connectors.deps, connectors.syncs, [node(ACME.handbook)]);
  expect(await drain(connectors.deps, first)).toEqual({ ok: true, value: "done" });
  await connectors.deliver();
  notion.editPage(ACME.holidays, ["The office closes on Carnival Monday."]);
  older = first;

  expect(await findNotionChanges(connectors.deps, older)).toEqual({ ok: true, value: "superseded" });
  if (newer === undefined) throw new Error("The older cycle never looked at Notion");
  expect(await drain(connectors.deps, newer)).toEqual({ ok: true, value: "done" });

  expect(await Promise.all(UNDER_HANDBOOK.map((id) => upsertOf(connectors.deps, id)))).toEqual(
    UNDER_HANDBOOK.map(() => "queued"),
  );
});

// fails if: two cycles of the sync that run at once, as an attempt of an activity and the one that timed out before it,
// leave a page twice on the work list or twice in the Core
it("two cycles that run at once leave a new page once on the work list and once in the Core", async () => {
  const { deps, sync, deliver } = await synced();
  const leave = "1a2b3c4d-0005-4000-8000-000000000005";
  notion.addPage({ id: leave, parentId: ACME.holidays, title: "Parental leave", paragraphs: ["Twenty weeks."] });

  const both = await Promise.all([cycle(deps, sync), cycle(deps, sync)]);
  await deliver();

  expect(both).toEqual([
    { ok: true, value: "done" },
    { ok: true, value: "done" },
  ]);
  expect(core.search("twenty weeks")).toEqual([
    { document_id: node(leave), kind: "page", parents: [node(leave), node(ACME.holidays), node(ACME.handbook)] },
  ]);
  expect(await readConnectorSync(deps, { workspaceId, connectorId })).toMatchObject({ documents: 7, failed: 0 });
});

const leave = "1a2b3c4d-0005-4000-8000-000000000005";

/**
 * #337: two attempts of a batch that read the page Parental leave in crossed order. The older reads it; the newer,
 * started past the older's deadline, takes a higher version and waits at its own read, so the older marks the node done
 * first. `newerReads` lets the newer read the page as it is then and put its upsert on the queue after the older's;
 * it returns that upsert. `during: "load"` crosses them in the initial load, with the page there from the start;
 * `"cycle"`, in a cycle after the initial load, which put the page alone on the work list.
 */
async function crossedReads(options: { during: "load" | "cycle"; paragraphs: string[]; wholeRead?: boolean }) {
  let newerReading: () => void = () => undefined;
  let releaseNewer: () => void = () => undefined;
  const newerRead = new Promise<void>((resolve) => {
    newerReading = resolve;
  });
  const newerMayRead = new Promise<void>((resolve) => {
    releaseNewer = resolve;
  });
  let reads = 0;
  let newer: Promise<unknown> | undefined;
  const connectors = await service({
    wrap: (api) => ({
      ...api,
      page: async (pageId) => {
        if (pageId === leave) {
          reads += 1;
          if (reads === 1 && options.wholeRead === true) {
            // The newer attempt reads the page and marks the node before the older one goes on with its read.
            expect(await syncNotionBatch(connectors.deps, sync)).toMatchObject({ ok: true });
          } else if (reads === 1) {
            // The older attempt reads the page; the newer one, past its deadline, starts and takes a higher version.
            newer = syncNotionBatch(connectors.deps, sync);
            await newerRead;
          } else if (reads === 2 && options.wholeRead !== true) {
            newerReading();
            await newerMayRead;
          }
        }
        return api.page(pageId);
      },
    }),
  });
  const page = { id: leave, parentId: ACME.holidays, title: "Parental leave", paragraphs: options.paragraphs };
  if (options.during === "load") notion.addPage(page);
  const sync = await select(connectors.deps, connectors.syncs, [node(ACME.handbook)]);
  if (options.during === "cycle") {
    expect(await drain(connectors.deps, sync)).toEqual({ ok: true, value: "done" });
    await connectors.deliver();
    notion.addPage(page);
    expect((await findNotionChanges(connectors.deps, sync)).ok).toBe(true);
  }
  expect(await drain(connectors.deps, sync)).toEqual({ ok: true, value: "done" });
  const newerReads = async (): Promise<UpsertWorkflowInput> => {
    const launched = connectors.upserts.length;
    releaseNewer();
    expect(await newer).toMatchObject({ ok: true });
    expect(reads).toBe(2);
    // The newer attempt's work list starts at the page, so its first upsert is the page's.
    const upsert = connectors.upserts[launched];
    if (upsert === undefined) throw new Error("The newer attempt put nothing on the queue");
    return upsert;
  };
  return { ...connectors, sync, newerReads };
}

/** The Core gets `upsert` and applies it, but its answer is lost: the upsert stays on the queue for another attempt. */
async function lostAnswer(deps: Deps, upserts: UpsertWorkflowInput[], upsert: UpsertWorkflowInput) {
  upserts.splice(upserts.indexOf(upsert), 1);
  const payload = await payloadOfUpsert(deps, workspaceId, upsert.upsertId);
  if (payload === undefined) throw new Error("The upsert has no payload");
  expect((await deps.core.upsertDocument(payload)).ok).toBe(true);
}

/** How many documents the Core holds now. */
const coreDocuments = () => new Set(core.kept.map((document) => document.document_id)).size;

// fails if: of two attempts of a batch that read the same page in crossed order, the older marking the node first and
// the newer reaching the Core first, the older's superseded upsert makes the page count as failed, though the Core has
// the newer version (#337)
it("two attempts of a batch that read a page in crossed order leave it counted as a document, not as failed", async () => {
  const connectors = await crossedReads({ during: "cycle", paragraphs: ["Twenty weeks."] });
  await connectors.newerReads();
  // The newer upsert reaches the Core first, and the Core refuses the older one as superseded.
  await connectors.deliver("newestFirst");

  expect(await upsertOf(connectors.deps, node(leave))).toBe("indexed");
  expect(core.search("twenty weeks")).toHaveLength(1);
  expect(await readConnectorSync(connectors.deps, { workspaceId, connectorId })).toMatchObject({
    documents: 7,
    failed: 0,
  });
});

// fails if: the sync's end does not wait for the newer write of a node whose own upsert the Core refused as superseded,
// so the initial load ends synced with that node counted neither as a document nor as failed (#337)
it("an initial load whose crossed page's newer write is still on the queue waits for it, and counts 7 of 7", async () => {
  const connectors = await crossedReads({ during: "load", paragraphs: ["Twenty weeks."] });
  const newer = await connectors.newerReads();
  await lostAnswer(connectors.deps, connectors.upserts, newer);
  await connectors.deliver();
  expect(coreDocuments()).toBe(7);

  expect(await queuedSyncUpserts(connectors.deps, connectors.sync)).toBe(1);
  expect((await sendUpsert(connectors.deps, { workspaceId, upsertId: newer.upsertId, attempt: 2 })).ok).toBe(true);
  expect(await queuedSyncUpserts(connectors.deps, connectors.sync)).toBe(0);
  expect(await readConnectorSync(connectors.deps, { workspaceId, connectorId })).toMatchObject({
    documents: 7,
    failed: 0,
  });
});

// fails if: a crossed page whose newer write ends failed counts neither as a document nor as failed (#337)
it("a crossed page whose newer write ends failed counts as failed", async () => {
  const connectors = await crossedReads({ during: "load", paragraphs: ["Twenty weeks."] });
  const newer = await connectors.newerReads();
  await lostAnswer(connectors.deps, connectors.upserts, newer);
  await connectors.deliver();
  // The queue gives up on the newer write, its answers lost each time.
  const failed = { workspaceId, upsertId: newer.upsertId, failureCode: "core_unavailable" };
  expect(await failUpsert(connectors.deps, failed)).toBeDefined();

  expect(await queuedSyncUpserts(connectors.deps, connectors.sync)).toBe(0);
  expect(await readConnectorSync(connectors.deps, { workspaceId, connectorId })).toMatchObject({
    documents: 6,
    failed: 1,
  });
});

// fails if: a crossed page counts as cut by the older read's text, which the Core refused, though the newer text the
// Core holds was not cut (#337)
it("a crossed page counts as cut by the read whose text the Core holds", async () => {
  const connectors = await crossedReads({ during: "cycle", paragraphs: longParagraphs() });
  notion.editPage(leave, ["Twenty weeks."]);
  await connectors.newerReads();
  await connectors.deliver("newestFirst");

  expect(core.search("twenty weeks")).toHaveLength(1);
  expect(await readConnectorSync(connectors.deps, { workspaceId, connectorId })).toMatchObject({
    documents: 7,
    truncated: 0,
    failed: 0,
  });
});

// fails if: a node on its way to the Core again counts by the last upsert of its document that ended, though the Core
// refused it as superseded, rather than by the newer one the Core holds (#337)
it("an edited page whose last ended upsert was refused as superseded still counts while its new text waits", async () => {
  const connectors = await crossedReads({ during: "cycle", paragraphs: ["Twenty weeks."], wholeRead: true });
  // The newer upsert went on the queue first; the older one, after it, reaches the Core last and is refused.
  await connectors.deliver();
  expect(await upsertOf(connectors.deps, node(leave))).toBe("failed");
  notion.editPage(leave, ["Twenty-four weeks."]);
  expect(await cycle(connectors.deps, connectors.sync)).toEqual({ ok: true, value: "done" });

  expect(await readConnectorSync(connectors.deps, { workspaceId, connectorId })).toMatchObject({
    documents: 7,
    failed: 0,
  });
});

/** Paragraphs of about 2.1 MB in all: past the ceiling of a document's text. */
const longParagraphs = () => Array.from({ length: 21 }, (_, index) => `Paragraph ${index}. ${"leave ".repeat(16_667)}`);

/** How many transactions of this worker's database Postgres shows waiting on a lock. */
async function lockWaiters(): Promise<number> {
  // Through the pool: inside a transaction pg_stat_activity is a snapshot that never changes.
  const { rows } = await db.$client.query<{ n: number }>(
    `select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return rows[0]?.n ?? 0;
}

/** Waits until `operation` finished or Postgres shows `waiters` transactions waiting on a lock. */
async function finishedOrWaiting(operation: Promise<unknown>, waiters: number): Promise<void> {
  let finished = false;
  const settle = () => {
    finished = true;
  };
  // Observed, not awaited: a rejection reaches whoever awaits `operation`.
  operation.then(settle, settle);
  await expect
    .poll(async () => finished || (await lockWaiters()) >= waiters, { timeout: 5_000, interval: 10 })
    .toBe(true);
}

/**
 * The barrier of #293: a connection of the test holds the connector's row as an owner's write does, `FOR SHARE` before
 * the fix, until `release`: a transaction that writes the connector's row after its nodes stops there, past its nodes.
 */
async function holdingConnector() {
  const holder = await db.$client.connect();
  await holder.query("begin");
  await holder.query("select id from connector where workspace_id = $1 and id = $2 for share", [
    workspaceId,
    connectorId,
  ]);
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

// fails if: the cycle's look holds the connector's row shared while it puts a page back on the work list and writes the
// row after it, so a batch that read the page and holds the row shared too waits for the page, and Postgres aborts one
// of the two as a deadlock (#293)
it("a cycle's look and a batch that reads a page it puts back on the work list both end without a deadlock", async () => {
  const { deps, sync } = await synced();
  notion.editPage(ACME.holidays, ["The office closes on Carnival Monday."]);
  expect((await findNotionChanges(deps, sync)).ok).toBe(true);
  notion.editPage(ACME.holidays, ["The office closes on Carnival Monday and Tuesday."]);

  const { release } = await holdingConnector();
  const look = findNotionChanges(deps, sync);
  await finishedOrWaiting(look, 1);
  const batch = syncNotionBatch(deps, sync);
  await finishedOrWaiting(batch, 2);
  await release();

  expect(await endings([look, batch])).toEqual(["fulfilled", "fulfilled"]);
});

// fails if: two looks of the same sync at once (an activity's attempt and the one before it, past its deadline) both
// hold the connector's row shared and both write it after their pages, and Postgres aborts one as a deadlock (#293)
it("two looks at Notion of the same sync at once both end without a deadlock", async () => {
  const { deps, sync } = await synced();
  notion.editPage(ACME.holidays, ["The office closes on Carnival Monday."]);

  const { release } = await holdingConnector();
  const first = findNotionChanges(deps, sync);
  await finishedOrWaiting(first, 1);
  const second = findNotionChanges(deps, sync);
  await finishedOrWaiting(second, 2);
  await release();

  expect(await endings([first, second])).toEqual(["fulfilled", "fulfilled"]);
});

// fails if: a page edited after the initial load stops counting as a document while its new text is on the queue,
// though the Core still has it
it("an edited page still counts as a document while its new text waits on the queue", async () => {
  const { deps, sync } = await synced();
  notion.editPage(ACME.holidays, ["The office closes on Carnival Monday."]);

  expect(await cycle(deps, sync)).toEqual({ ok: true, value: "done" });

  expect(await upsertOf(deps, node(ACME.holidays))).toBe("queued");
  expect(await readConnectorSync(deps, { workspaceId, connectorId })).toMatchObject({ documents: 6, failed: 0 });
});

// fails if: a page that comes back from the trash after the sweep took it out counts as a document before the Core has
// it again, by an upsert that reached the Core before it was taken out
it("a page back from the trash counts as a document again only once the Core indexed it again", async () => {
  const { deps, sync, deliver } = await synced();
  notion.trashPage(ACME.regional);
  expect(await sweep(deps, sync)).toBe(1);
  expect(await readConnectorSync(deps, { workspaceId, connectorId })).toMatchObject({ documents: 5 });

  notion.restorePage(ACME.regional);
  expect(await cycle(deps, sync)).toEqual({ ok: true, value: "done" });
  expect(await readConnectorSync(deps, { workspaceId, connectorId })).toMatchObject({ documents: 5 });
  await deliver();

  expect(core.search("anniversary")).toHaveLength(1);
  expect(await readConnectorSync(deps, { workspaceId, connectorId })).toMatchObject({ documents: 6, failed: 0 });
});

/** A proxy in front of the fake Core that holds the removals until the test releases them. */
async function holdingRemovals() {
  const proxy = await new HoldingProxy({ target: core.url, path: "/v1/documents/remove" }).start();
  onTestFinished(() => proxy.close());
  return proxy;
}

// fails if: a removal the Connectors gave up on reaches the Core after a newer selection put the page back, and the page
// stays out of the search for good
it("a removal that reaches the Core after the Connectors gave up on it does not keep a page put back out of the search", async () => {
  const { deps, syncs, deliver, sync } = await synced();
  const proxy = await holdingRemovals();
  const impatient: Deps = {
    ...deps,
    core: createHttpCoreClient({ url: proxy.url, token: CORE_TOKEN, timeoutMs: 200 }),
  };
  notion.trashPage(ACME.regional);
  expect(await sweepNotionBatch(impatient, { ...sync, after: null })).toEqual({
    ok: false,
    error: { code: "core_unavailable", retryable: true },
  });
  expect(proxy.holding).toBe(1);

  notion.restorePage(ACME.regional);
  const newer = await select(deps, syncs, [node(ACME.handbook)]);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  await deliver();
  await proxy.release();
  // #288: the Core refuses the older removal, and the page never leaves the search.
  expect(core.search("anniversary")).toHaveLength(1);
  expect(await sweep(deps, newer)).toBe(0);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  await deliver();

  expect(core.search("anniversary")).toHaveLength(1);
});

// fails if: a removal still on its way to the Core while a newer selection puts the page back and the newer sync reads
// it lands after that read, and nothing reads the page again
it("a page put back while its removal is on its way to the Core is read again once the removal ends", async () => {
  const { deps, syncs, deliver, sync } = await synced();
  const proxy = await holdingRemovals();
  const slow: Deps = { ...deps, core: createHttpCoreClient({ url: proxy.url, token: CORE_TOKEN, timeoutMs: 10_000 }) };
  notion.trashPage(ACME.regional);
  const swept = sweepNotionBatch(slow, { ...sync, after: null });
  await expect.poll(() => proxy.holding, { timeout: 5_000, interval: 20 }).toBe(1);

  notion.restorePage(ACME.regional);
  const newer = await select(deps, syncs, [node(ACME.handbook)]);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  await deliver();
  await proxy.release();
  expect(await swept).toMatchObject({ ok: true, value: { removed: 0 } });
  // #288: the Core refuses the older removal, and the page never leaves the search.
  expect(core.search("anniversary")).toHaveLength(1);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  await deliver();

  expect(core.search("anniversary")).toHaveLength(1);
});

// fails if: the answer of a removal that a later removal took the node over from is dropped, and the page it took out
// of the Core after a newer selection put it back stays out of the search
it("a removal that answers after a later one took the page out does not keep the page put back out of the search", async () => {
  const { deps, syncs, deliver, sync } = await synced();
  const first = await holdingRemovals();
  const second = await holdingRemovals();
  const through = (proxy: HoldingProxy): Deps => ({
    ...deps,
    core: createHttpCoreClient({ url: proxy.url, token: CORE_TOKEN, timeoutMs: 10_000 }),
  });
  notion.trashPage(ACME.regional);
  const sweptFirst = sweepNotionBatch(through(first), { ...sync, after: null });
  await expect.poll(() => first.holding, { timeout: 5_000, interval: 20 }).toBe(1);
  const sweptSecond = sweepNotionBatch(through(second), { ...sync, after: null });
  await expect.poll(() => second.holding, { timeout: 5_000, interval: 20 }).toBe(1);
  await second.release();
  expect(await sweptSecond).toMatchObject({ ok: true, value: { removed: 1 } });

  notion.restorePage(ACME.regional);
  const newer = await select(deps, syncs, [node(ACME.handbook)]);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  await deliver();
  expect(core.search("anniversary")).toHaveLength(1);
  await first.release();
  expect(await sweptFirst).toMatchObject({ ok: true, value: { removed: 0 } });
  // #288: the Core refuses the older removal, and the page never leaves the search.
  expect(core.search("anniversary")).toHaveLength(1);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  await deliver();

  expect(core.search("anniversary")).toHaveLength(1);
});

// fails if: a removal that never answered, reaching the Core after the page was read again, keeps the page out of the
// search, or the sweep forgets the removal's mark once it reads the page again
it("a removal that never answered and reaches the Core after the page was read again leaves it in the search", async () => {
  const { deps, syncs, deliver, sync } = await synced();
  const proxy = await holdingRemovals();
  const impatient: Deps = {
    ...deps,
    core: createHttpCoreClient({ url: proxy.url, token: CORE_TOKEN, timeoutMs: 200 }),
  };
  notion.trashPage(ACME.regional);
  expect(await sweepNotionBatch(impatient, { ...sync, after: null })).toEqual({
    ok: false,
    error: { code: "core_unavailable", retryable: true },
  });
  notion.restorePage(ACME.regional);
  const newer = await select(deps, syncs, [node(ACME.handbook)]);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  await deliver();
  expect(await sweep(deps, newer)).toBe(0);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  await deliver();
  expect(core.search("anniversary")).toHaveLength(1);

  await proxy.release();
  // #288: the Core refuses the older removal, and the page never leaves the search.
  expect(core.search("anniversary")).toHaveLength(1);
  expect(await sweep(deps, newer)).toBe(0);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  await deliver();

  expect(core.search("anniversary")).toHaveLength(1);
});

// fails if: the answer of the batch's next attempt takes the mark of the removal that never answered before it, and
// that removal, reaching the Core after the page came back, keeps it out of the search
it("a removal that never answered stays marked after the next attempt's removal answered", async () => {
  const { deps, syncs, deliver, sync } = await synced();
  const proxy = await holdingRemovals();
  const impatient: Deps = {
    ...deps,
    core: createHttpCoreClient({ url: proxy.url, token: CORE_TOKEN, timeoutMs: 200 }),
  };
  notion.trashPage(ACME.regional);
  expect(await sweepNotionBatch(impatient, { ...sync, after: null })).toMatchObject({ ok: false });
  expect(await sweepNotionBatch(deps, { ...sync, after: null })).toMatchObject({ ok: true, value: { removed: 1 } });

  notion.restorePage(ACME.regional);
  const newer = await select(deps, syncs, [node(ACME.handbook)]);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  await deliver();
  expect(core.search("anniversary")).toHaveLength(1);
  await proxy.release();
  // #288: the Core refuses the older removal, and the page never leaves the search.
  expect(core.search("anniversary")).toHaveLength(1);
  expect(await sweep(deps, newer)).toBe(0);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  await deliver();

  expect(core.search("anniversary")).toHaveLength(1);
});

// fails if: an older removal's answer takes the mark of a newer one that never answered, and the newer one, reaching
// the Core after the page came back, keeps it out of the search
it("a removal that never answered stays marked after an older removal answered", async () => {
  const { deps, syncs, deliver, sync } = await synced();
  const older = await holdingRemovals();
  const newer = await holdingRemovals();
  notion.trashPage(ACME.regional);
  const sweptOlder = sweepNotionBatch(
    { ...deps, core: createHttpCoreClient({ url: older.url, token: CORE_TOKEN, timeoutMs: 10_000 }) },
    { ...sync, after: null },
  );
  await expect.poll(() => older.holding, { timeout: 5_000, interval: 20 }).toBe(1);
  const impatient: Deps = {
    ...deps,
    core: createHttpCoreClient({ url: newer.url, token: CORE_TOKEN, timeoutMs: 200 }),
  };
  expect(await sweepNotionBatch(impatient, { ...sync, after: null })).toMatchObject({ ok: false });
  await older.release();
  expect(await sweptOlder).toMatchObject({ ok: true, value: { removed: 1 } });

  notion.restorePage(ACME.regional);
  const selected = await select(deps, syncs, [node(ACME.handbook)]);
  expect(await drain(deps, selected)).toEqual({ ok: true, value: "done" });
  await deliver();
  expect(core.search("anniversary")).toHaveLength(1);
  await newer.release();
  // #288: the Core refuses the older removal, and the page never leaves the search.
  expect(core.search("anniversary")).toHaveLength(1);
  expect(await sweep(deps, selected)).toBe(0);
  expect(await drain(deps, selected)).toEqual({ ok: true, value: "done" });
  await deliver();

  expect(core.search("anniversary")).toHaveLength(1);
});

// fails if: a removal the Core refuses, answering after a removal that never answered took the page put back out of
// the Core, leaves the page out, though the refusal shows the Core is past it
it("a refused removal that answers for a page put back reads the page again", async () => {
  const { deps, syncs, deliver, sync } = await synced();
  const lost = await holdingRemovals();
  const refused = await holdingRemovals();
  notion.trashPage(ACME.regional);
  const impatient: Deps = {
    ...deps,
    core: createHttpCoreClient({ url: lost.url, token: CORE_TOKEN, timeoutMs: 200 }),
  };
  expect(await sweepNotionBatch(impatient, { ...sync, after: null })).toMatchObject({ ok: false });
  const sweptRefused = sweepNotionBatch(
    { ...deps, core: createHttpCoreClient({ url: refused.url, token: CORE_TOKEN, timeoutMs: 10_000 }) },
    { ...sync, after: null },
  );
  await expect.poll(() => refused.holding, { timeout: 5_000, interval: 20 }).toBe(1);

  notion.restorePage(ACME.regional);
  const newer = await select(deps, syncs, [node(ACME.handbook)]);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  await deliver();
  await lost.release();
  // #288: the Core refuses the older removal, and the page never leaves the search.
  expect(core.search("anniversary")).toHaveLength(1);
  core.failNext(1);
  await refused.release();
  expect(await sweptRefused).toEqual({ ok: false, error: { code: "core_unavailable", retryable: true } });
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  await deliver();

  expect(core.search("anniversary")).toHaveLength(1);
});

// fails if: the pages under a page that comes back to the selection stay out of the Core, their parents being the same
it.each([
  {
    how: "moved back into the selection",
    leave: () => notion.movePage(ACME.holidays, ACME.minutes),
    back: () => notion.movePage(ACME.holidays, ACME.handbook),
  },
  {
    how: "restored from the trash",
    leave: () => notion.trashPage(ACME.holidays),
    back: () => notion.restorePage(ACME.holidays),
  },
])("the pages under a page $how come back to the search with it", async ({ leave, back }) => {
  const { deps, sync, deliver } = await synced();
  leave();
  expect(await sweep(deps, sync)).toBe(2);
  expect(core.search("anniversary")).toEqual([]);

  back();
  expect(await cycle(deps, sync)).toEqual({ ok: true, value: "done" });
  expect(await cycle(deps, sync)).toEqual({ ok: true, value: "done" });
  await deliver();

  expect(core.search("December 24")).toHaveLength(1);
  expect(core.search("anniversary")).toEqual([
    {
      document_id: node(ACME.regional),
      kind: "page",
      parents: [node(ACME.regional), node(ACME.holidays), node(ACME.handbook)],
    },
  ]);
});

// fails if: a 429 in the middle of a sweep's batch drops the count of the documents the batch already took out
it("a 429 in the middle of a sweep's batch keeps the count of what the batch already took out", async () => {
  let limited = false;
  const connectors = await service({
    wrap: (api) => ({
      ...api,
      page: async (id) => {
        if (!limited && core.removed.length === 1) {
          limited = true;
          notion.rateLimitNext(1, 121);
        }
        return api.page(id);
      },
    }),
  });
  const sync = await select(connectors.deps, connectors.syncs, [node(ACME.handbook)]);
  expect(await drain(connectors.deps, sync)).toEqual({ ok: true, value: "done" });
  await connectors.deliver();
  notion.deletePage(ACME.regional);
  notion.deletePage(ACME.designer);

  const first = await sweepNotionBatch(connectors.deps, { ...sync, after: null });
  expect(first).toMatchObject({ ok: true, value: { waitMs: 121_000, removed: 1 } });
  if (!first.ok || typeof first.value === "string" || !("waitMs" in first.value)) throw new Error("The sweep went on");

  expect(await sweep(connectors.deps, sync, first.value.after)).toBe(1);
  expect([...core.removed].sort()).toEqual([node(ACME.regional), node(ACME.designer)].sort());
});

// fails if: a page back on the work list counts by the upsert it had before the sweep took it out, which the Core no
// longer has
it("a page back from the trash and on the work list again does not count as a document before it is read", async () => {
  const { deps, sync } = await synced();
  notion.trashPage(ACME.regional);
  expect(await sweep(deps, sync)).toBe(1);

  notion.restorePage(ACME.regional);
  expect(await findNotionChanges(deps, sync)).toMatchObject({ ok: true });

  expect(await readConnectorSync(deps, { workspaceId, connectorId })).toMatchObject({ documents: 5, failed: 0 });
});

// fails if: a read that began before the removal ended, and whose upsert reached the Core before the removal, counts as
// the read after it, and nothing reads the page again
it("a page whose read began before its removal ended is read again after it", async () => {
  const { deps, syncs, deliver, sync } = await synced();
  const proxy = await holdingRemovals();
  const slow: Deps = { ...deps, core: createHttpCoreClient({ url: proxy.url, token: CORE_TOKEN, timeoutMs: 10_000 }) };
  notion.trashPage(ACME.regional);
  const swept = sweepNotionBatch(slow, { ...sync, after: null });
  await expect.poll(() => proxy.holding, { timeout: 5_000, interval: 20 }).toBe(1);
  notion.restorePage(ACME.regional);
  const newer = await select(deps, syncs, [node(ACME.handbook)]);
  let raced = false;
  const reading: Deps = {
    ...deps,
    launcher: {
      launch: async (input) => {
        await deps.launcher.launch(input);
        if (raced || (await upsertOf(deps, node(ACME.regional))) !== "queued") return;
        raced = true;
        // The read's upsert reaches the Core first, then the removal, which ends before the read marks the page.
        await deliver();
        await proxy.release();
        expect(await swept).toMatchObject({ ok: true, value: { removed: 0 } });
      },
      close: () => deps.launcher.close(),
    },
  };

  expect(await drain(reading, newer)).toEqual({ ok: true, value: "done" });
  await deliver();

  expect(raced).toBe(true);
  expect(core.search("anniversary")).toHaveLength(1);
});

// fails if: a removal asked before the page came back, held on its way and reaching the Core after the newer read, takes
// the page out of the search, even until the next sweep (#288)
it("a removal that reaches the Core after the page came back and was read again never takes it out of the search", async () => {
  const { deps, syncs, deliver, sync } = await synced();
  const proxy = await holdingRemovals();
  const impatient: Deps = {
    ...deps,
    core: createHttpCoreClient({ url: proxy.url, token: CORE_TOKEN, timeoutMs: 200 }),
  };
  notion.trashPage(ACME.regional);
  expect(await sweepNotionBatch(impatient, { ...sync, after: null })).toEqual({
    ok: false,
    error: { code: "core_unavailable", retryable: true },
  });
  notion.restorePage(ACME.regional);
  const newer = await select(deps, syncs, [node(ACME.handbook)]);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  await deliver();
  expect(core.search("anniversary")).toHaveLength(1);

  await proxy.release();

  expect(core.search("anniversary")).toHaveLength(1);
});

// fails if: the upsert of an older read of a page, reaching the Core after the upsert of a newer read, puts the old text
// back (#288)
it("an older read of a page that reaches the Core after a newer one does not put the old text back", async () => {
  const { deps, syncs, deliver } = await service();
  const sync = await select(deps, syncs, [node(ACME.handbook)]);
  expect(await drain(deps, sync)).toEqual({ ok: true, value: "done" });
  notion.editPage(ACME.holidays, ["The office closes on Carnival Monday."]);
  expect(await cycle(deps, sync)).toEqual({ ok: true, value: "done" });

  await deliver("newestFirst");

  expect(core.search("Carnival Monday")).toHaveLength(1);
  expect(core.search("December 24")).toEqual([]);
});

// fails if: the version of a read is taken when its document goes on the queue rather than when the read began, so an
// older attempt of a batch, which read the page before the sweep took it out and puts it on the queue after, brings the
// page back to the search for good (#288)
it("an older attempt of a batch that read a page before the sweep took it out does not bring it back", async () => {
  const { deps, deliver, sync } = await synced();
  notion.editPage(ACME.regional, ["Porto closes on June 24, the city's anniversary."]);
  expect(await findNotionChanges(deps, sync)).toMatchObject({ ok: true });
  const reached = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  let holding = true;
  // The older attempt stops in the middle of the read, as an activity past its deadline that the worker still runs.
  const older: Deps = {
    ...deps,
    notion: (token, check) => {
      const api = deps.notion(token, check);
      return {
        ...api,
        blockChildren: async (blockId, cursor) => {
          if (holding && blockId === ACME.regional) {
            holding = false;
            reached.resolve();
            await held.promise;
          }
          return api.blockChildren(blockId, cursor);
        },
      };
    },
  };
  const olderAttempt = syncNotionBatch(older, sync);
  await reached.promise;
  expect(await drain(deps, sync)).toEqual({ ok: true, value: "done" });
  await deliver();
  notion.trashPage(ACME.regional);
  expect(await sweep(deps, sync)).toBe(1);

  held.resolve();
  expect(await olderAttempt).toMatchObject({ ok: true });
  await deliver();

  expect(core.search("anniversary")).toEqual([]);
});

// fails if: a removal the Core answers as superseded counts as one that took the page out, and a page gone again, whose
// newer removal is still on its way, is left in the search with no sweep to take it out (#288)
it("a removal answered as superseded leaves a page gone again to the next sweep, which takes it out", async () => {
  const { deps, syncs, deliver, sync } = await synced();
  const first = await holdingRemovals();
  const second = await holdingRemovals();
  notion.trashPage(ACME.regional);
  const sweptFirst = sweepNotionBatch(
    { ...deps, core: createHttpCoreClient({ url: first.url, token: CORE_TOKEN, timeoutMs: 10_000 }) },
    { ...sync, after: null },
  );
  await expect.poll(() => first.holding, { timeout: 5_000, interval: 20 }).toBe(1);
  notion.restorePage(ACME.regional);
  const newer = await select(deps, syncs, [node(ACME.handbook)]);
  expect(await drain(deps, newer)).toEqual({ ok: true, value: "done" });
  await deliver();
  notion.trashPage(ACME.regional);
  const impatient: Deps = {
    ...deps,
    core: createHttpCoreClient({ url: second.url, token: CORE_TOKEN, timeoutMs: 200 }),
  };
  expect(await sweepNotionBatch(impatient, { ...newer, after: null })).toMatchObject({ ok: false });

  await first.release();
  expect(await sweptFirst).toMatchObject({ ok: true, value: { removed: 0 } });
  expect(core.search("anniversary")).toHaveLength(1);
  await sweep(deps, newer);

  expect(core.search("anniversary")).toEqual([]);
  await second.release();
});

/** Where the connector's Connection stands. */
const stateOf = async (deps: Deps) => {
  const sync = await readConnectorSync(deps, { workspaceId, connectorId });
  return sync && { connectionState: sync.connectionState, reconnectReason: sync.reconnectReason };
};

/** An Owner reconnects the Connection, and Notion takes the token again. */
async function reconnect(deps: Deps) {
  notion.acceptToken(NOTION_TOKEN);
  expect(await reconnectConnector(deps, { workspaceId, connectorId })).toEqual({ ok: true });
}

// fails if: a token Notion refuses in a cycle ends the synced connector's sync in error instead of pausing it, or the
// paused cycle asks the vault and Notion again, or, reconnected, the cycle does not read what was edited meanwhile
it("a token Notion refuses in a cycle pauses the sync, and reconnected the cycle reads what was edited", async () => {
  const { deps, sync, deliver } = await synced();
  notion.editPage(ACME.holidays, ["The office closes on Carnival Monday."]);
  notion.refuseToken();

  expect(await findNotionChanges(deps, sync)).toEqual({ ok: true, value: "paused" });
  expect(await stateOf(deps)).toEqual({
    connectionState: "needs_reconnecting",
    reconnectReason: "provider_unauthorized",
  });
  const reads = vault.reads;
  expect(await findNotionChanges(deps, sync)).toEqual({ ok: true, value: "paused" });
  expect(vault.reads).toBe(reads);
  expect(core.search("Carnival Monday")).toEqual([]);

  await reconnect(deps);
  expect(await cycle(deps, sync)).toEqual({ ok: true, value: "done" });
  await deliver();

  expect(core.search("Carnival Monday")).toHaveLength(1);
  expect(await stateOf(deps)).toEqual({ connectionState: "authorized", reconnectReason: null });
});

// fails if: a credential the vault no longer gives ends the cycle's sync in error instead of pausing it
it("a credential the vault no longer gives pauses the cycle, for the vault's reason", async () => {
  const { deps, sync } = await synced();
  vault.revoke(toPublicId("credential", credentialId));

  expect(await findNotionChanges(deps, sync)).toEqual({ ok: true, value: "paused" });
  expect(await stateOf(deps)).toEqual({ connectionState: "needs_reconnecting", reconnectReason: "credential_invalid" });
});

// fails if: the sweep of a connector that needs reconnecting looks at Notion or takes a document out of the Core, or,
// reconnected, does not take out what is gone
it("while the connector needs reconnecting, the sweep takes nothing out, and reconnected it does", async () => {
  const { deps, sync } = await synced();
  notion.deletePage(ACME.regional);
  notion.refuseToken();
  expect(await sweepNotionBatch(deps, { ...sync, after: null })).toEqual({ ok: true, value: "paused" });
  expect(await stateOf(deps)).toEqual({
    connectionState: "needs_reconnecting",
    reconnectReason: "provider_unauthorized",
  });

  // Notion would answer now, but the connector still waits for an Owner.
  notion.acceptToken(NOTION_TOKEN);
  const reads = vault.reads;
  expect(await sweepNotionBatch(deps, { ...sync, after: null })).toEqual({ ok: true, value: "paused" });
  expect(vault.reads).toBe(reads);
  expect(core.removed).toEqual([]);
  expect(core.search("anniversary")).toHaveLength(1);

  await reconnect(deps);
  expect(await sweep(deps, sync)).toBe(1);

  expect(core.removed).toEqual([node(ACME.regional)]);
  expect(core.search("anniversary")).toEqual([]);
});

// fails if: the sweep's removal of a connector that needs reconnecting takes a version from the sequence before it
// waits, rather than taking none until it is asked after the reconnection (#255, #288)
it("a sweep's removal that waits for a reconnection takes no version", async () => {
  let armed = false;
  const connectors = await service({
    wrap: (api) => ({
      ...api,
      page: async (id) => {
        if (armed && id === ACME.regional) {
          armed = false;
          vault.revoke(toPublicId("credential", credentialId));
          expect(await findNotionChanges(connectors.deps, sync)).toEqual({ ok: true, value: "paused" });
        }
        return api.page(id);
      },
    }),
  });
  const sync = await select(connectors.deps, connectors.syncs, [node(ACME.handbook)]);
  expect(await drain(connectors.deps, sync)).toEqual({ ok: true, value: "done" });
  await connectors.deliver();
  notion.trashPage(ACME.regional);
  armed = true;
  const before = await nextCoreVersion(connectors.deps.db);

  expect(await sweepNotionBatch(connectors.deps, { ...sync, after: null })).toEqual({ ok: true, value: "paused" });

  expect(await nextCoreVersion(connectors.deps.db)).toBe(before + 1);
  expect(core.removed).toEqual([]);
});

// fails if: a sweep's batch that began while the connector was authorized takes a document out of the Core once a
// cycle paused the connector, which leaves the search while the Connection is paused, or, reconnected, the sweep does
// not take it out (#255)
it("a sweep's batch that finds the connector paused while it reads Notion takes nothing out until a reconnection", async () => {
  let armed = false;
  let paused = false;
  const connectors = await service({
    wrap: (api) => ({
      ...api,
      page: async (id) => {
        if (armed && !paused && id === ACME.regional) {
          // The sweep holds its token and has read the connector; meanwhile the vault stops giving the credential, and
          // a cycle pauses the connector.
          paused = true;
          vault.revoke(toPublicId("credential", credentialId));
          expect(await findNotionChanges(connectors.deps, sync)).toEqual({ ok: true, value: "paused" });
        }
        return api.page(id);
      },
    }),
  });
  const sync = await select(connectors.deps, connectors.syncs, [node(ACME.handbook)]);
  expect(await drain(connectors.deps, sync)).toEqual({ ok: true, value: "done" });
  await connectors.deliver();
  notion.trashPage(ACME.regional);
  armed = true;

  expect(await sweepNotionBatch(connectors.deps, { ...sync, after: null })).toEqual({ ok: true, value: "paused" });
  expect(paused).toBe(true);
  expect(await stateOf(connectors.deps)).toEqual({
    connectionState: "needs_reconnecting",
    reconnectReason: "credential_invalid",
  });
  expect(core.removed).toEqual([]);
  expect(core.search("anniversary")).toHaveLength(1);

  vault.replace(toPublicId("credential", credentialId), NOTION_TOKEN);
  await reconnect(connectors.deps);
  expect(await sweep(connectors.deps, sync)).toBe(1);

  expect(core.removed).toEqual([node(ACME.regional)]);
  expect(core.search("anniversary")).toEqual([]);
});

// #317: a document whose upsert failed with the Core down is read again by a later cycle, not left failed.

/** The upserts launched so far end failed: the first `forNow` with the Core down, the rest refused. */
async function failAll(deps: Deps, upserts: UpsertWorkflowInput[], forNow: number) {
  for (const [index, upsert] of upserts.splice(0).entries()) {
    const failureCode = index < forNow ? "core_unavailable" : "core_refused";
    await failUpsert(deps, { workspaceId, upsertId: upsert.upsertId, failureCode });
  }
}

// fails if: a page whose upsert failed with the Core down stays failed after the cycle, or one the Core refused, which
// would be refused the same again, is read again
it("a cycle reads again the pages whose upserts failed with the Core down, and not the one the Core refused", async () => {
  const { deps, syncs, upserts } = await service();
  const sync = await select(deps, syncs, [node(ACME.handbook)]);
  expect(await drain(deps, sync)).toEqual({ ok: true, value: "done" });
  await failAll(deps, upserts, 5);
  const before = await readConnectorSync(deps, { workspaceId, connectorId });

  expect(await cycle(deps, sync)).toEqual({ ok: true, value: "done" });

  expect(before).toMatchObject({ documents: 0, failed: 6 });
  expect(upserts).toHaveLength(5);
  expect(await readConnectorSync(deps, { workspaceId, connectorId })).toMatchObject({ documents: 0, failed: 1 });
});

// fails if: a page left out of the index at the plan's limit stays failed after a later cycle, so a bigger plan never
// brings it back to the search (ADR-0159, #1350)
it("a cycle reads again the pages left out at the plan's limit of indexed knowledge", async () => {
  const { deps, syncs, upserts } = await service();
  const sync = await select(deps, syncs, [node(ACME.handbook)]);
  await drain(deps, sync);
  for (const upsert of upserts.splice(0)) {
    await failUpsert(deps, { workspaceId, upsertId: upsert.upsertId, failureCode: "storage_limit_reached" });
  }
  expect(await readConnectorSync(deps, { workspaceId, connectorId })).toMatchObject({ documents: 0, failed: 6 });

  expect(await cycle(deps, sync)).toEqual({ ok: true, value: "done" });

  expect(upserts).toHaveLength(6);
  expect(await readConnectorSync(deps, { workspaceId, connectorId })).toMatchObject({ documents: 0, failed: 0 });
});

// fails if: an update of an indexed page left out at the plan's limit is never read again, because the older text the
// Core still holds counts first, so the page keeps its old text in the search for good (ADR-0159, #1350 review)
it("a page whose update was left out at the plan's limit goes back on the work list, its older text still in the search", async () => {
  const { deps, sync, upserts } = await synced();
  upserts.splice(0);
  notion.editPage(ACME.regional, ["Regional holidays move to Friday."]);
  expect(await cycle(deps, sync)).toEqual({ ok: true, value: "done" });
  const updates = upserts.splice(0);
  expect(updates).toHaveLength(1);
  for (const update of updates) {
    await failUpsert(deps, { workspaceId, upsertId: update.upsertId, failureCode: "storage_limit_reached" });
  }

  const requeued = await db.transaction((tx) => requeueFailedWrites(tx, notionNode, sync, FAILED_FOR_NOW));

  expect(requeued).toBe(1);
  expect(core.search("Regional holidays move to Friday")).toEqual([]);
});

// fails if: the pages of a connector are put back on the work list by a key of another workspace
it("the pages whose upserts failed with the Core down go back on the work list only for their own workspace", async () => {
  const { deps, syncs, upserts } = await service();
  const sync = await select(deps, syncs, [node(ACME.handbook)]);
  await drain(deps, sync);
  await failAll(deps, upserts, 6);

  const requeued = await db.transaction((tx) =>
    requeueFailedWrites(
      tx,
      notionNode,
      { ...sync, workspaceId: "0199e5c2-0000-7000-8000-0000000000a2" },
      FAILED_FOR_NOW,
    ),
  );

  expect(requeued).toBe(0);
  expect(await readConnectorSync(deps, { workspaceId, connectorId })).toMatchObject({ documents: 0, failed: 6 });
});
