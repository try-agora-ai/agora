import { toPublicId } from "@agora/contracts";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createTemporalUpsertLauncher } from "../adapters/temporal-upsert-launcher.ts";
import { closeDb, type Db } from "../db/db.ts";
import type { CoreUpsertRequest } from "../ports/core-client.ts";
import type { UpsertLauncher } from "../ports/upsert-launcher.ts";
import { upsertWorkflowId } from "../queues.ts";
import { CORE_TOKEN, removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeAgoraApi } from "../testing/fake-agora-api.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { historyText, startTemporal, upsertWorkerFor } from "../testing/temporal.ts";
import { enqueueUpsert, type FinishedUpsert, getDocumentUpsert, sendUpsert } from "../upserts/upserts.ts";

// #244: the upsert queue takes a document to the Core through Temporal, carrying only its reference (DEC-053).

const CANARY_TEXT = "canary-text-7f3a9c-the-document-body";
const CANARY_TITLE = "canary-title-2b81d4-the-document-title";

const workspaceId = "0199e5c2-0000-7000-8000-0000000000a1";
const dataSourceId = "datasource_0199e5c2-0000-7000-8000-0000000000b1";

const documentOf = (text: string, overrides: { workspaceId?: string; documentId?: string } = {}) => ({
  workspace_id: toPublicId("workspace", overrides.workspaceId ?? workspaceId),
  data_source_id: dataSourceId,
  document_id: overrides.documentId ?? "notion-page-1",
  kind: "page",
  title: CANARY_TITLE,
  parents: ["notion-page-1", "notion-root"],
  sections: [{ level: 0, prefix: "Intro", content: text }],
  source_url: "https://notion.so/page-1",
  updated_at_ms: 1_760_000_000_000,
});

let env: TestWorkflowEnvironment;
let launcher: UpsertLauncher;
let db: Db;
let core: FakeCore;
let bucket: Awaited<ReturnType<typeof testBucket>>;
beforeAll(async () => {
  env = await startTemporal();
  launcher = createTemporalUpsertLauncher({ address: env.address, namespace: env.namespace ?? "default" });
  bucket = await testBucket();
});
beforeEach(async () => {
  db = testDb();
  core = await new FakeCore({ token: CORE_TOKEN, maxTextBytes: 64 }).start();
  return async () => {
    await core.close();
    await closeDb(db);
  };
});
afterAll(async () => {
  await removeTestBucket(bucket);
  await launcher?.close();
  await env?.teardown();
});

/** Puts the document on the queue and waits for its workflow's end. */
async function upsertToEnd(deps: ReturnType<typeof testDeps>, document: CoreUpsertRequest) {
  const worker = await upsertWorkerFor(env, deps);
  return worker.runUntil(async () => {
    const { upsertId } = await enqueueUpsert(deps, document);
    const handle = env.client.workflow.getHandle(upsertWorkflowId(upsertId));
    return { upsertId, result: await handle.result(), history: await handle.fetchHistory() };
  });
}

// fails if: the document does not reach the Core, or its text or title travel through the workflow (DEC-053)
it("a document put on the queue reaches the Core, and its text never enters the workflow's history", async () => {
  const deps = testDeps({ db, bucket, coreUrl: core.url, launcher });
  const document = documentOf(CANARY_TEXT);

  const { upsertId, result, history } = await upsertToEnd(deps, document);

  expect(result).toEqual({ status: "indexed", textBytes: 41 });
  // #288: the queue gives a version to a document that came without one.
  expect(core.kept).toEqual([{ ...document, version: expect.any(Number) }]);
  const text = historyText(history);
  // The decoding works: the upsert's own id, which the workflow does carry, is there.
  expect(text).toContain(upsertId);
  expect(text).not.toContain(CANARY_TEXT);
  expect(text).not.toContain(CANARY_TITLE);
});

// fails if: a failure of the Core is not retried, or a retry writes the document a second time
it("with the Core failing twice, the document is written once, on the third attempt", async () => {
  const deps = testDeps({ db, bucket, coreUrl: core.url, launcher });
  core.failNext(2, 503);

  const { result } = await upsertToEnd(deps, documentOf("Friday, as planned."));

  expect(result).toEqual({ status: "indexed", textBytes: 24 });
  expect(core.calls).toBe(3);
  expect(core.kept).toHaveLength(1);
  expect(await getDocumentUpsert(deps, { workspaceId, dataSourceId, documentId: "notion-page-1" })).toEqual({
    status: "indexed",
    textBytes: 24,
    attempts: 3,
    failureCode: null,
  });
});

// fails if: a document the Core cut at its ceiling is recorded as kept whole
it("a document the Core cut at its ceiling is recorded as cut", async () => {
  const deps = testDeps({ db, bucket, coreUrl: core.url, launcher });

  const { result } = await upsertToEnd(deps, documentOf("x".repeat(100)));

  expect(result).toEqual({ status: "truncated", textBytes: 64 });
  expect(await getDocumentUpsert(deps, { workspaceId, dataSourceId, documentId: "notion-page-1" })).toEqual({
    status: "truncated",
    textBytes: 64,
    attempts: 1,
    failureCode: null,
  });
});

// fails if: a refusal of the Core is retried, or the upsert ends without its reason
it("a document the Core refuses fails at once, with the Core's reason", async () => {
  const deps = testDeps({ db, bucket, coreUrl: core.url, launcher });
  core.failNext(1, 401);

  const { result } = await upsertToEnd(deps, documentOf("Friday, as planned."));

  expect(result).toEqual({ status: "failed", failureCode: "core_unauthorized" });
  expect(core.calls).toBe(1);
  expect(await getDocumentUpsert(deps, { workspaceId, dataSourceId, documentId: "notion-page-1" })).toEqual({
    status: "failed",
    textBytes: null,
    attempts: 1,
    failureCode: "core_unauthorized",
  });
});

// fails if: the queue retries the Core past its maximum, or the upsert stays queued after the last attempt
it("a Core still down after the last attempt fails the upsert as unavailable", async () => {
  const deps = testDeps({ db, bucket, coreUrl: core.url, launcher });
  core.failNext(3, 503);

  const { result } = await upsertToEnd(deps, documentOf("Friday, as planned."));

  expect(result).toEqual({ status: "failed", failureCode: "core_unavailable" });
  expect(core.calls).toBe(3);
  expect(core.kept).toEqual([]);
  expect(await getDocumentUpsert(deps, { workspaceId, dataSourceId, documentId: "notion-page-1" })).toEqual({
    status: "failed",
    textBytes: null,
    attempts: 3,
    failureCode: "core_unavailable",
  });
});

// fails if: a document of a workspace at its plan's limit of indexed knowledge reaches the Core, is tried again, or
// ends without the reason the Library and the agent read; or another workspace's document stops with it (ADR-0159)
it("a document of a workspace at its plan's limit is not sent to the Core and ends failed with the limit's reason", async () => {
  const otherWorkspaceId = "0199e5c2-0000-7000-8000-0000000000a2";
  const api = await new FakeAgoraApi().start();
  try {
    api.stop(workspaceId);
    const ended: FinishedUpsert[] = [];
    const deps = testDeps({ db, bucket, coreUrl: core.url, launcher, agoraApiUrl: api.url, ended });

    const stopped = await upsertToEnd(deps, documentOf("Friday, as planned."));
    const other = await upsertToEnd(deps, documentOf("Friday, as planned.", { workspaceId: otherWorkspaceId }));

    expect(stopped.result).toEqual({ status: "failed", failureCode: "storage_limit_reached" });
    expect(other.result).toEqual({ status: "indexed", textBytes: 24 });
    expect(core.calls).toBe(1);
    expect(core.kept.map((document) => document.workspace_id)).toEqual([toPublicId("workspace", otherWorkspaceId)]);
    expect(await getDocumentUpsert(deps, { workspaceId, dataSourceId, documentId: "notion-page-1" })).toEqual({
      status: "failed",
      textBytes: null,
      attempts: 1,
      failureCode: "storage_limit_reached",
    });
    expect(ended.map((upsert) => [upsert.status, upsert.failureCode])).toEqual([
      ["failed", "storage_limit_reached"],
      ["indexed", undefined],
    ]);
  } finally {
    await api.close();
  }
});

// fails if: one workspace reads how another's document reached the Core
it("the result of a document is read in its own workspace only", async () => {
  const deps = testDeps({ db, bucket, coreUrl: core.url, launcher });
  const otherWorkspaceId = "0199e5c2-0000-7000-8000-0000000000a2";

  await upsertToEnd(deps, documentOf("Friday, as planned."));

  const document = { dataSourceId, documentId: "notion-page-1" };
  expect(await getDocumentUpsert(deps, { workspaceId: otherWorkspaceId, ...document })).toBeUndefined();
  expect(await getDocumentUpsert(deps, { workspaceId, ...document })).toMatchObject({ status: "indexed" });
});

// fails if: an upsert launched again (a repeated start) or an attempt repeated after its end calls the Core again
it("an upsert launched again, or attempted again after its end, does not call the Core a second time", async () => {
  const deps = testDeps({ db, bucket, coreUrl: core.url, launcher });
  const worker = await upsertWorkerFor(env, deps);

  const again = await worker.runUntil(async () => {
    const { upsertId } = await enqueueUpsert(deps, documentOf("Friday, as planned."));
    const handle = env.client.workflow.getHandle(upsertWorkflowId(upsertId));
    await handle.result();
    const before = (await handle.describe()).runId;
    await launcher.launch({ upsertId, workspaceId, retry: deps.upsertRetry });
    const after = (await handle.describe()).runId;
    return { sent: await sendUpsert(deps, { workspaceId, upsertId, attempt: 1 }), sameRun: after === before };
  });

  expect(again).toEqual({ sent: { ok: true, value: { status: "indexed", textBytes: 24 } }, sameRun: true });
  expect(core.calls).toBe(1);
});

// fails if: an upsert the Core refuses for a newer write of the document it already applied is tried again, ends as a
// failure of the document in the metrics, or its old text replaces the newer one (#288)
it("an upsert the Core is already past ends superseded, after one call and apart from the failures", async () => {
  const ended: FinishedUpsert[] = [];
  const deps = testDeps({ db, bucket, coreUrl: core.url, launcher, ended });
  await upsertToEnd(deps, { ...documentOf("Friday, as planned."), version: 9 });

  const { result } = await upsertToEnd(deps, { ...documentOf("Thursday, as first planned."), version: 8 });

  expect(result).toEqual({ status: "superseded" });
  expect(core.calls).toBe(2);
  expect(core.search("Thursday")).toEqual([]);
  expect(ended.map((upsert) => upsert.status)).toEqual(["indexed", "superseded"]);
  expect(await getDocumentUpsert(deps, { workspaceId, dataSourceId, documentId: "notion-page-1" })).toEqual({
    status: "failed",
    textBytes: null,
    attempts: 1,
    failureCode: "superseded",
  });
});

// fails if: an upsert that failed for good reaches the metrics without the code of its reason (#325)
it("an upsert that failed for good is counted with the code of its reason", async () => {
  const ended: FinishedUpsert[] = [];
  const deps = testDeps({ db, bucket, coreUrl: core.url, launcher, ended });
  core.failNext(1, 401);

  await upsertToEnd(deps, documentOf("Friday, as planned."));

  expect(ended.map(({ status, failureCode }) => ({ status, failureCode }))).toEqual([
    { status: "failed", failureCode: "core_unauthorized" },
  ]);
});
