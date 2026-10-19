import { toPublicId } from "@agora/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { closeDb, type Db } from "../db/db.ts";
import type { Deps } from "../deps.ts";
import type { NotionApi } from "../ports/notion-api.ts";
import type { SyncWorkflowInput } from "../ports/sync-launcher.ts";
import type { UpsertWorkflowInput } from "../ports/upsert-launcher.ts";
import { CORE_TOKEN, removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { ACME, FakeNotion } from "../testing/fake-notion.ts";
import { FakeVault } from "../testing/fake-vault.ts";
import { getDocumentUpsert, sendUpsert } from "../upserts/upserts.ts";
import { ensureConnector, readConnectorSync, selectConnectorRoots } from "./connectors.ts";
import { findNotionChanges } from "./notion-cycle.ts";
import { sweepNotionBatch } from "./notion-sweep.ts";
import { syncNotionBatch } from "./notion-sync.ts";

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
  });
  const wrap = options.wrap;
  const deps: Deps = wrap === undefined ? base : { ...base, notion: (token) => wrap(base.notion(token)) };
  await ensureConnector(deps, { workspaceId, connectorId, dataSourceId, credentialId });
  /** Takes every upsert launched so far to the Core, as the queue's workflow does. */
  const deliver = async () => {
    for (const upsert of upserts.splice(0)) {
      const sent = await sendUpsert(deps, { workspaceId, upsertId: upsert.upsertId, attempt: 1 });
      expect(sent.ok).toBe(true);
    }
  };
  return { deps, syncs, deliver };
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

/** Runs the sweep's batches to its end, as the workflow does; returns how many documents it took out. */
async function sweep(deps: Deps, sync: SyncWorkflowInput): Promise<number> {
  let after: string | null = null;
  let removed = 0;
  for (;;) {
    const swept = await sweepNotionBatch(deps, { ...sync, after });
    if (!swept.ok || typeof swept.value !== "object" || !("next" in swept.value)) {
      throw new Error(`The sweep stopped: ${JSON.stringify(swept)}`);
    }
    removed += swept.value.removed;
    if (swept.value.next === null) return removed;
    after = swept.value.next;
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
