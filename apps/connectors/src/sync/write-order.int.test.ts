import { toPublicId } from "@agora/contracts";
import { uuidv7 } from "@agora/domain/ids";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { closeDb, type Db } from "../db/db.ts";
import type { Deps } from "../deps.ts";
import { CORE_TOKEN, removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { nextCoreVersion } from "../upserts/upserts.repo.ts";
import { enqueueUpsert, failUpsert, payloadOfUpsert, sendUpsert } from "../upserts/upserts.ts";
import { ensureConnector } from "./connectors.ts";
import {
  countDriveDocuments,
  countQueuedDriveUpserts,
  listDriveNodes,
  markDriveNodeDone,
  pendingDriveNodes,
  queueDriveNodes,
} from "./drive.repo.ts";
import {
  countDocuments,
  countQueuedUpserts,
  listCutNodes,
  markNodeDone,
  pendingNodes,
  queueNodes,
} from "./sync.repo.ts";

// #337: three writes of one document, versions v1 < v2 < v3, in every order they can go on the queue and reach the
// Core, with any one cut at the ceiling and none, one or all three of them failing. The first on the queue marks the
// node, as the attempt that read it first does. After each step, the sync's count of the node is compared with what the
// Core holds, and the sync may only stop waiting once that count is the final one. The Connection's page lists the node
// as cut exactly when the count does (#298).

const workspaceId = "0199e5c2-0000-7000-8000-0000000003a1";
const credentialId = "0199e5c2-0000-7000-8000-0000000003e1";
const dataSourceId = "0199e5c2-0000-7000-8000-0000000003b1";

let bucket: Awaited<ReturnType<typeof testBucket>>;
let db: Db;
let core: FakeCore;
beforeAll(async () => {
  bucket = await testBucket();
});
beforeEach(async () => {
  db = testDb();
  core = await new FakeCore({ token: CORE_TOKEN }).start();
  return async () => {
    await core.close();
    await closeDb(db);
  };
});
afterAll(() => removeTestBucket(bucket));

type Write = 0 | 1 | 2;
/**
 * `fails`: the write never reaches the Core and its trip ends failed. `lost`: the Core applies it, and its answer comes
 * only after the other two.
 */
type Fault = { write: Write; kind: "fails" | "lost" } | "none" | "allFail";
type Case = { enqueued: Write[]; delivered: Write[]; cut: Write };
type Count = { documents: number; truncated: number; failed: number; queued: number };

const ORDERS: Write[][] = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];
const WRITES: Write[] = [0, 1, 2];
const FAULTS: Fault[] = [
  ...WRITES.flatMap((write) => [
    { write, kind: "fails" as const },
    { write, kind: "lost" as const },
  ]),
  "none",
  "allFail",
];
/** Every order on the queue, every order to the Core, and each write the one cut: 108 cases for each fault. */
const CASES: Case[] = ORDERS.flatMap((enqueued) =>
  ORDERS.flatMap((delivered) => WRITES.map((cut) => ({ enqueued, delivered, cut }))),
);

type Provider = {
  name: "notion" | "drive";
  provider: "notion" | "google_drive";
  /** Puts the node on the sync's work list and returns how to mark it done with an upsert. */
  node: (
    deps: Deps,
    connectorId: string,
    syncId: string,
    nodeId: string,
  ) => Promise<(upsertId: string, textCut: boolean) => Promise<void>>;
  count: (deps: Deps, connectorId: string, syncId: string) => Promise<Count>;
  /** Whether the Connection's page lists the node as cut: 1 or 0. */
  listedCut: (deps: Deps, connectorId: string, nodeId: string) => Promise<number>;
};

/** Far more than the cases of a test, so one page holds every node of its connector. */
const EVERY_NODE = { after: undefined, limit: 1000 };

const notion: Provider = {
  name: "notion",
  provider: "notion",
  node: async (deps, connectorId, syncId, nodeId) => {
    const now = deps.clock.now();
    await deps.db.transaction((tx) =>
      queueNodes(tx, workspaceId, connectorId, {
        syncId,
        now,
        ids: () => uuidv7(now),
        items: [{ nodeId, kind: "page", parents: [] }],
      }),
    );
    const [row] = await pendingNodes(deps.db, workspaceId, connectorId, syncId, 1);
    if (row === undefined) throw new Error("The node is not on the work list");
    return (upsertId, textCut) =>
      deps.db.transaction((tx) => markNodeDone(tx, workspaceId, row, { upsertId, textCut, readAt: now }));
  },
  count: async (deps, connectorId, syncId) => {
    const { documents, truncated, failed } = await countDocuments(deps.db, workspaceId, connectorId, { syncId });
    return {
      documents,
      truncated,
      failed,
      queued: await countQueuedUpserts(deps.db, workspaceId, connectorId, syncId),
    };
  },
  listedCut: async (deps, connectorId, nodeId) =>
    (await listCutNodes(deps.db, workspaceId, connectorId, EVERY_NODE)).filter((node) => node.nodeId === nodeId).length,
};

const drive: Provider = {
  name: "drive",
  provider: "google_drive",
  node: async (deps, connectorId, syncId, nodeId) => {
    const now = deps.clock.now();
    await deps.db.transaction((tx) =>
      queueDriveNodes(tx, workspaceId, connectorId, {
        syncId,
        now,
        ids: () => uuidv7(now),
        items: [{ nodeId, kind: "file", parents: [] }],
      }),
    );
    const [row] = await pendingDriveNodes(deps.db, workspaceId, connectorId, syncId, 1);
    if (row === undefined) throw new Error("The node is not on the work list");
    return async (upsertId, textCut) => {
      await deps.db.transaction((tx) =>
        markDriveNodeDone(tx, workspaceId, row, { upsertId, textCut, modifiedTime: null }),
      );
    };
  },
  count: async (deps, connectorId, syncId) => {
    const { documents, truncated, failed } = await countDriveDocuments(deps.db, workspaceId, connectorId, { syncId });
    return {
      documents,
      truncated,
      failed,
      queued: await countQueuedDriveUpserts(deps.db, workspaceId, connectorId, syncId),
    };
  },
  listedCut: async (deps, connectorId, nodeId) =>
    (await listDriveNodes(deps.db, workspaceId, connectorId, { list: "cut", ...EVERY_NODE })).filter(
      (node) => node.nodeId === nodeId,
    ).length,
};

/** Runs one case on a node of its own; returns each step's mismatch with what the Core holds. */
async function runCase(
  deps: Deps,
  provider: Provider,
  connectorId: string,
  fault: Fault,
  index: number,
  c: Case,
): Promise<string[]> {
  const syncId = uuidv7(deps.clock.now());
  const documentId = `${provider.name}-case-${index}`;
  const markDone = await provider.node(deps, connectorId, syncId, documentId);
  // The versions are taken as the reads begin, in their order; the reads put their writes on the queue in another.
  const versions = [await nextCoreVersion(deps.db), await nextCoreVersion(deps.db), await nextCoreVersion(deps.db)];
  const upsertIds = new Map<Write, string>();
  const idOf = (write: Write) => {
    const upsertId = upsertIds.get(write);
    if (upsertId === undefined) throw new Error("The write is not on the queue");
    return upsertId;
  };
  for (const write of c.enqueued) {
    const { upsertId } = await enqueueUpsert(
      deps,
      {
        workspace_id: toPublicId("workspace", workspaceId),
        data_source_id: toPublicId("dataSource", dataSourceId),
        document_id: documentId,
        kind: "page",
        parents: [documentId],
        title: `Version ${write + 1}`,
        sections: [{ level: 0, content: `Text of version ${write + 1}.` }],
        updated_at_ms: 0,
        version: versions[write],
      },
      { textCut: write === c.cut },
    );
    upsertIds.set(write, upsertId);
  }
  const [marker = 0] = c.enqueued;
  await markDone(idOf(marker), marker === c.cut);

  const fails = (write: Write) =>
    fault === "allFail" || (typeof fault === "object" && fault.write === write && fault.kind === "fails");
  const lost = typeof fault === "object" && fault.kind === "lost" ? fault.write : undefined;
  let answerLost = false;
  const steps: { count: Count; listedCut: number; expected: Omit<Count, "queued"> | undefined }[] = [];
  const step = async () => {
    const kept = core.kept.filter((document) => document.document_id === documentId).at(-1);
    const held = kept === undefined ? undefined : versions.indexOf(kept.version ?? -1);
    const count = await provider.count(deps, connectorId, syncId);
    const listedCut = await provider.listedCut(deps, connectorId, documentId);
    if (answerLost && held === lost) {
      // The Core holds a write whose answer has not come: the sync cannot know it yet, and must wait for it.
      steps.push({ count, listedCut, expected: undefined });
      return;
    }
    const outstanding = c.enqueued.length > c.delivered.slice(0, steps.length).length || answerLost;
    steps.push({
      count,
      listedCut,
      expected:
        held === undefined
          ? { documents: 0, truncated: 0, failed: outstanding ? 0 : 1 }
          : { documents: 1, truncated: held === c.cut ? 1 : 0, failed: 0 },
    });
  };

  await step();
  for (const write of c.delivered) {
    const upsertId = idOf(write);
    if (fails(write)) {
      expect(await failUpsert(deps, { workspaceId, upsertId, failureCode: "core_unavailable" })).toBeDefined();
    } else if (write === lost) {
      const payload = await payloadOfUpsert(deps, workspaceId, upsertId);
      if (payload === undefined) throw new Error("The upsert has no payload");
      expect((await deps.core.upsertDocument(payload)).ok).toBe(true);
      answerLost = true;
    } else {
      expect((await sendUpsert(deps, { workspaceId, upsertId, attempt: 1 })).ok).toBe(true);
    }
    await step();
  }
  if (lost !== undefined) {
    expect((await sendUpsert(deps, { workspaceId, upsertId: idOf(lost), attempt: 2 })).ok).toBe(true);
    answerLost = false;
    await step();
  }

  const last = steps.at(-1);
  if (last?.expected === undefined) throw new Error("The case ended with an answer outstanding");
  const final = { ...last.expected, queued: 0 };
  const name = `${provider.name} ${JSON.stringify({ ...c, fault })}`;
  return steps.flatMap(({ count, listedCut, expected }, at) => {
    const problems: string[] = [];
    if (listedCut !== count.truncated)
      problems.push(`step ${at}: listed ${listedCut} as cut, counted ${count.truncated} cut`);
    if (expected === undefined && count.queued !== 1)
      problems.push(`step ${at}: queued ${count.queued} while an answer is lost`);
    if (expected !== undefined) {
      const { queued: _, ...counted } = count;
      if (JSON.stringify(counted) !== JSON.stringify(expected))
        problems.push(`step ${at}: counted ${JSON.stringify(counted)}, the Core holds ${JSON.stringify(expected)}`);
    }
    // Once the sync stops waiting, the count it shows must be the one it ends with.
    if (count.queued === 0 && JSON.stringify(count) !== JSON.stringify(final))
      problems.push(`step ${at}: done waiting at ${JSON.stringify(count)}, ends at ${JSON.stringify(final)}`);
    return problems.map((problem) => `${name} ${problem}`);
  });
}

/** Runs every case with `fault` on a connector of its own, a few at a time. */
async function runAll(provider: Provider, fault: Fault): Promise<string[]> {
  const deps = testDeps({
    db,
    bucket,
    coreUrl: core.url,
    // Each test delivers the upserts itself, as the queue's workflow would.
    launcher: { launch: () => Promise.resolve(), close: () => Promise.resolve() },
  });
  const connectorId = uuidv7(deps.clock.now());
  await ensureConnector(deps, { workspaceId, connectorId, provider: provider.provider, dataSourceId, credentialId });
  const problems: string[] = [];
  for (let start = 0; start < CASES.length; start += 8) {
    const chunk = CASES.slice(start, start + 8);
    const found = await Promise.all(
      chunk.map((c, offset) => runCase(deps, provider, connectorId, fault, start + offset, c)),
    );
    problems.push(...found.flat());
  }
  return problems;
}

// fails if: a node counts by a write other than the highest version the Core accepted (the one the Core holds), the
// sync stops waiting while a higher write than that is still on its way (#337), or the Connection's page lists the node
// as cut when the count does not, or the other way round (#298)
it.each(
  [notion, drive].flatMap((provider) =>
    FAULTS.map((fault) => ({ provider, fault, name: provider.name, label: JSON.stringify(fault) })),
  ),
)(
  "$name, fault $label: whatever order three writes of a node go on the queue and reach the Core, the node counts by what the Core holds",
  async ({ provider, fault }) => {
    const problems = await runAll(provider, fault);
    expect({ cases: CASES.length, problems: problems.length, first: problems.slice(0, 5) }).toEqual({
      cases: 108,
      problems: 0,
      first: [],
    });
  },
);
