import { toPublicId } from "@agora/contracts";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { closeDb, type Db } from "../db/db.ts";
import type { Deps } from "../deps.ts";
import type { RootsReadInput, SyncWorkflowInput } from "../ports/sync-launcher.ts";
import type { UpsertWorkflowInput } from "../ports/upsert-launcher.ts";
import { removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { ACME, FakeNotion } from "../testing/fake-notion.ts";
import { FakeVault } from "../testing/fake-vault.ts";
import { getDocumentUpsert } from "../upserts/upserts.ts";
import { reconnectConnector } from "./connection-state.ts";
import { listConnectorRoots } from "./connector-roots.ts";
import { selectConnectorRoots } from "./connector-selection.ts";
import { ensureConnector, readConnectorSync } from "./connectors.ts";
import { readNotionRoots } from "./notion-roots.ts";
import { syncNotionBatch } from "./notion-sync.ts";

// #255: a credential that stopped working puts the connector in "needs reconnecting" and its sync waits, with its work
// list as it is; a reconnection lets it read on from there. The batches are called one by one, as the workflow calls
// them, so a test puts the revocation or the reconnection exactly where it wants.

const OLD_TOKEN = "secret_canary-old-notion-token-3a9f";
const NEW_TOKEN = "secret_canary-new-notion-token-81c2";
const workspaceId = "0199e5c2-0000-7000-8000-0000000000a1";
const otherWorkspaceId = "0199e5c2-0000-7000-8000-0000000000a2";
const connectorId = "0199e5c2-0000-7000-8000-0000000000c1";
const credentialId = "0199e5c2-0000-7000-8000-0000000000e1";
const dataSourceId = "0199e5c2-0000-7000-8000-0000000000b1";
const credential = toPublicId("credential", credentialId);

const node = (id: string) => `notion-${id}`;

let bucket: Awaited<ReturnType<typeof testBucket>>;
let db: Db;
let notion: FakeNotion;
let vault: FakeVault;
beforeAll(async () => {
  bucket = await testBucket();
});
beforeEach(async () => {
  db = testDb();
  notion = await new FakeNotion({ token: OLD_TOKEN, pageSize: 2 }).start();
  vault = await new FakeVault().start();
  vault.keep({
    workspaceId: toPublicId("workspace", workspaceId),
    credentialId: credential,
    accessToken: OLD_TOKEN,
    status: "active",
  });
  return async () => {
    await Promise.all([notion.close(), vault.close()]);
    await closeDb(db);
  };
});
afterAll(() => removeTestBucket(bucket));

/**
 * The Connectors with the fake Notion and vault; the upserts are only kept, and so are the syncs woken up and the reads
 * of the roots asked for (#318).
 */
async function service() {
  const syncs: SyncWorkflowInput[] = [];
  const reads: RootsReadInput[] = [];
  const upserts: UpsertWorkflowInput[] = [];
  const resumed: string[] = [];
  const logs: string[] = [];
  const deps: Deps = testDeps({
    db,
    bucket,
    coreUrl: "http://127.0.0.1:9",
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
    syncResumer: {
      resume: async ({ syncId }) => {
        resumed.push(syncId);
      },
    },
    rootsReader: {
      read: async (input) => {
        reads.push(input);
      },
    },
    logs,
  });
  await ensureConnector(deps, { workspaceId, connectorId, provider: "notion", dataSourceId, credentialId });
  const selected = await selectConnectorRoots(deps, { workspaceId, connectorId, rootIds: [node(ACME.handbook)] });
  expect(selected.ok).toBe(true);
  const sync = syncs.at(-1);
  if (sync === undefined) throw new Error("The selection started no sync");
  return { deps, sync, upserts, resumed, reads, logs };
}

/** Runs the sync's batches until one is not `more`, as the workflow does; returns that one. */
async function drain(deps: Deps, sync: SyncWorkflowInput) {
  for (;;) {
    const taken = await syncNotionBatch(deps, sync);
    if (!taken.ok || taken.value !== "more") return taken;
  }
}

const stateOf = async (deps: Deps) => {
  const sync = await readConnectorSync(deps, { workspaceId, connectorId });
  return sync && { connectionState: sync.connectionState, reconnectReason: sync.reconnectReason, status: sync.status };
};

/** Handbook and what is under it in the fake Notion: its pages and the database Tasks. */
const UNDER_HANDBOOK = [
  ...[ACME.handbook, ACME.holidays, ACME.regional, ACME.beta, ACME.designer].map(node),
  `notion-database-${ACME.tasks}`,
];

/** The pages and databases whose document went on the queue, among those of the fake Notion's tree. */
async function queued(deps: Deps) {
  const ids = [...UNDER_HANDBOOK, node(ACME.minutes), node(ACME.globex)];
  const statuses = await Promise.all(
    ids.map((documentId) =>
      getDocumentUpsert(deps, { workspaceId, dataSourceId: toPublicId("dataSource", dataSourceId), documentId }),
    ),
  );
  return ids.filter((_, index) => statuses[index] !== undefined);
}

// fails if: a credential the vault no longer gives ends the sync, leaves the connector authorized, or loses the pages
// already on their way to the Core
it("a credential the vault no longer gives pauses the sync where it is, and the connector needs reconnecting", async () => {
  const { deps, sync, upserts, logs } = await service();
  expect(await syncNotionBatch(deps, sync)).toEqual({ ok: true, value: "more" });

  vault.revoke(credential);
  const taken = await syncNotionBatch(deps, sync);

  expect(taken).toEqual({ ok: true, value: "paused" });
  expect(await stateOf(deps)).toEqual({
    connectionState: "needs_reconnecting",
    reconnectReason: "credential_invalid",
    status: "syncing",
  });
  expect(upserts).toHaveLength(1);
  expect(await queued(deps)).toEqual([node(ACME.handbook)]);
  const changes = logs.map((line) => JSON.parse(line)).filter((line) => line.msg === "connection needs reconnecting");
  expect(changes.map(({ connectionId, reason }) => ({ connectionId, reason }))).toEqual([
    { connectionId: toPublicId("connection", connectorId), reason: "credential_invalid" },
  ]);
});

// fails if: the page cannot say since when the Connection needs reconnecting (#298), the time is not the first refusal's,
// or a reconnection leaves it behind
it("the connector keeps since when it needs reconnecting, a later refusal does not move it, and a reconnection clears it", async () => {
  const { deps, sync } = await service();
  expect(await syncNotionBatch(deps, sync)).toEqual({ ok: true, value: "more" });
  const at = (iso: string): Deps => ({ ...deps, clock: { now: () => new Date(iso) } });
  const since = async () => (await readConnectorSync(deps, { workspaceId, connectorId }))?.needsReconnectingSince;

  vault.revoke(credential);
  expect(await syncNotionBatch(at("2026-10-16T11:02:00.000Z"), sync)).toEqual({ ok: true, value: "paused" });
  notion.refuseToken();
  await listConnectorRoots(at("2026-10-17T09:00:00.000Z"), { workspaceId, connectorId });
  const marked = await since();
  expect(await reconnectConnector(deps, { workspaceId, connectorId })).toEqual({ ok: true });

  expect(marked).toEqual(new Date("2026-10-16T11:02:00.000Z"));
  expect(await since()).toBeNull();
});

// fails if: a token Notion refuses ends the sync instead of pausing it, or is told with the vault's reason
it("a token Notion refuses pauses the sync the same way, for the provider's refusal", async () => {
  const { deps, sync } = await service();
  expect(await syncNotionBatch(deps, sync)).toEqual({ ok: true, value: "more" });

  notion.refuseToken();
  const taken = await syncNotionBatch(deps, sync);

  expect(taken).toEqual({ ok: true, value: "paused" });
  expect(await stateOf(deps)).toEqual({
    connectionState: "needs_reconnecting",
    reconnectReason: "provider_unauthorized",
    status: "syncing",
  });
});

// fails if: a sync waiting for the reconnection keeps asking the vault for a credential it knows does not work
it("while the connector needs reconnecting, its batches do not ask the vault again", async () => {
  const { deps, sync } = await service();
  expect(await syncNotionBatch(deps, sync)).toEqual({ ok: true, value: "more" });
  vault.revoke(credential);
  expect(await syncNotionBatch(deps, sync)).toEqual({ ok: true, value: "paused" });
  const reads = vault.reads;

  const again = await syncNotionBatch(deps, sync);

  expect(again).toEqual({ ok: true, value: "paused" });
  expect(vault.reads).toBe(reads);
});

// fails if: the reconnection does not wake the sync up, or the sync reads again, and sends to the Core again, a page it
// had read before the credential stopped working
it("reconnected, the sync reads on from its work list and does not read again what it had read", async () => {
  const { deps, sync, upserts, resumed } = await service();
  expect(await syncNotionBatch(deps, sync)).toEqual({ ok: true, value: "more" });
  vault.revoke(credential);
  expect(await syncNotionBatch(deps, sync)).toEqual({ ok: true, value: "paused" });

  vault.replace(credential, NEW_TOKEN);
  notion.acceptToken(NEW_TOKEN);
  expect(await reconnectConnector(deps, { workspaceId, connectorId })).toEqual({ ok: true });
  const taken = await drain(deps, sync);

  expect(resumed).toEqual([sync.syncId]);
  expect(taken).toEqual({ ok: true, value: "done" });
  expect(await stateOf(deps)).toEqual({ connectionState: "authorized", reconnectReason: null, status: "syncing" });
  expect(upserts).toHaveLength(6);
  expect(await queued(deps)).toEqual(UNDER_HANDBOOK);
});

// fails if: a batch that read the credential before a reconnection marks the reconnected connector as needing it,
// which would hold the sync until an Owner reconnected a second time
it("a credential that failed before a reconnection does not mark the connector reconnected meanwhile", async () => {
  const { deps, sync } = await service();
  expect(await syncNotionBatch(deps, sync)).toEqual({ ok: true, value: "more" });
  vault.revoke(credential);
  const held = vault.holdNextRead();

  const batch = syncNotionBatch(deps, sync);
  await held.arrived;
  vault.replace(credential, NEW_TOKEN);
  notion.acceptToken(NEW_TOKEN);
  expect(await reconnectConnector(deps, { workspaceId, connectorId })).toEqual({ ok: true });
  held.release();

  expect(await batch).toEqual({ ok: true, value: "more" });
  expect(await stateOf(deps)).toEqual({ connectionState: "authorized", reconnectReason: null, status: "syncing" });
  expect(await drain(deps, sync)).toEqual({ ok: true, value: "done" });
});

// fails if: a connector whose credential works again, with the word of the reconnection lost on its way, stays waiting
it("a connector that reads its roots again is authorized again, and its sync is woken up", async () => {
  const { deps, sync, resumed, reads } = await service();
  expect(await syncNotionBatch(deps, sync)).toEqual({ ok: true, value: "more" });
  vault.revoke(credential);
  expect(await syncNotionBatch(deps, sync)).toEqual({ ok: true, value: "paused" });

  vault.replace(credential, NEW_TOKEN);
  notion.acceptToken(NEW_TOKEN);
  // #318: the listing asks for a read of the roots, which is the one that reads Notion again.
  const listed = await listConnectorRoots(deps, { workspaceId, connectorId });
  const read = reads.at(-1);
  if (read === undefined) throw new Error("The listing asked for no read of the roots");
  const roots = await readNotionRoots(deps, read);

  expect(listed).toEqual({ ok: false, error: { code: "source_unavailable" } });
  expect(roots).toEqual({ ok: true, value: "done" });
  expect(await stateOf(deps)).toEqual({ connectionState: "authorized", reconnectReason: null, status: "syncing" });
  expect(resumed).toEqual([sync.syncId]);
});

// fails if: a reconnection named for another workspace reaches this workspace's connector
it("a reconnection named for another workspace does not touch the connector", async () => {
  const { deps, sync, resumed } = await service();
  expect(await syncNotionBatch(deps, sync)).toEqual({ ok: true, value: "more" });
  vault.revoke(credential);
  expect(await syncNotionBatch(deps, sync)).toEqual({ ok: true, value: "paused" });

  const elsewhere = await reconnectConnector(deps, { workspaceId: otherWorkspaceId, connectorId });

  expect(elsewhere).toEqual({ ok: false, error: { code: "not_found" } });
  expect(await stateOf(deps)).toMatchObject({ connectionState: "needs_reconnecting" });
  expect(resumed).toEqual([]);
});

// fails if: the database takes a connector that needs reconnecting without its reason, as a check whose condition is
// null lets through
it("the database refuses a connector that needs reconnecting without a reason", async () => {
  await service();

  const refused = db.$client.query(
    "update connector set connection_state = 'needs_reconnecting', reconnect_reason = null where workspace_id = $1 and id = $2",
    [workspaceId, connectorId],
  );

  await expect(refused).rejects.toThrow(/connector_reconnect_reason_check/);
});
