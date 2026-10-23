import { toPublicId } from "@agora/contracts";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createTemporalUpsertLauncher } from "../adapters/temporal-upsert-launcher.ts";
import { closeDb, type Db } from "../db/db.ts";
import { listFiles } from "../files/list-files.ts";
import { storeFile } from "../files/store-file.ts";
import type { UpsertLauncher, UpsertWorkflowInput } from "../ports/upsert-launcher.ts";
import { upsertWorkflowId } from "../queues.ts";
import { CORE_TOKEN, removeTestBucket, testBucket, testDb, testDeps } from "../testing/deps.ts";
import { FakeCore } from "../testing/fake-core.ts";
import { startTemporal, upsertWorkerFor } from "../testing/temporal.ts";
import { startLaunchRecovery } from "./launch-recovery.ts";
import { enqueueUpsert, getDocumentUpsert, type LaunchRecovery, recoverUpsertLaunches } from "./upserts.ts";

// #325: an upsert committed to the queue reaches its end even when its launch in Temporal was lost or left uncertain.

const workspaceId = "0199e5c2-0000-7000-8000-0000000000a1";
const dataSourceId = "datasource_0199e5c2-0000-7000-8000-0000000000b1";

const documentOf = (text: string, overrides: { workspaceId?: string; documentId?: string } = {}) => ({
  workspace_id: toPublicId("workspace", overrides.workspaceId ?? workspaceId),
  data_source_id: dataSourceId,
  document_id: overrides.documentId ?? "notion-page-1",
  kind: "page",
  title: "Plan",
  parents: [overrides.documentId ?? "notion-page-1"],
  sections: [{ level: 0, prefix: "Intro", content: text }],
  updated_at_ms: 1_760_000_000_000,
});

let env: TestWorkflowEnvironment;
let temporal: UpsertLauncher;
let db: Db;
let core: FakeCore;
let bucket: Awaited<ReturnType<typeof testBucket>>;
beforeAll(async () => {
  env = await startTemporal();
  temporal = createTemporalUpsertLauncher({ address: env.address, namespace: env.namespace ?? "default" });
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
afterAll(async () => {
  await removeTestBucket(bucket);
  await temporal?.close();
  await env?.teardown();
});

/** The test launchers open nothing of their own: the real launcher they wrap is closed at the file's end. */
const nothingToClose = (): Promise<void> => Promise.resolve();

/** A launch Temporal accepted whose answer never came back: the start is made, and the caller sees a transport error. */
class LostConfirmationLauncher implements UpsertLauncher {
  readonly launched: UpsertWorkflowInput[] = [];
  async launch(input: UpsertWorkflowInput): Promise<void> {
    this.launched.push(input);
    await temporal.launch(input);
    throw new Error("14 UNAVAILABLE: connection reset after the start was sent");
  }
  readonly close = nothingToClose;
}

/** A process that dies at the launch: the row is committed, and the start never leaves it. */
class DyingLauncher implements UpsertLauncher {
  readonly #reached = Promise.withResolvers<UpsertWorkflowInput>();
  /** Resolves once the upsert's row is committed and its launch began. */
  readonly reached = this.#reached.promise;
  launch(input: UpsertWorkflowInput): Promise<void> {
    this.#reached.resolve(input);
    // Never settles: the process is gone.
    return Promise.withResolvers<void>().promise;
  }
  readonly close = nothingToClose;
}

/** The deps of the process that starts after a crash: the real launcher, and a clock `ms` ahead. */
function restartedAfter(ms: number) {
  return {
    ...testDeps({ db, bucket, coreUrl: core.url, launcher: temporal }),
    clock: { now: () => new Date(Date.now() + ms) },
  };
}

// fails if: a launch Temporal accepted but whose answer was lost ends the upsert as failed, so the workflow it started
// finds it over and never takes the document to the Core
it("a launch whose confirmation was lost still takes the document to the Core", async () => {
  const launcher = new LostConfirmationLauncher();
  const deps = testDeps({ db, bucket, coreUrl: core.url, launcher });
  const worker = await upsertWorkerFor(env, deps);

  const { enqueued, result } = await worker.runUntil(async () => {
    const enqueued = await enqueueUpsert(deps, documentOf("Friday, as planned.")).then(
      () => "accepted",
      () => "refused",
    );
    const [launched] = launcher.launched;
    if (launched === undefined) throw new Error("the upsert was never launched");
    return { enqueued, result: await env.client.workflow.getHandle(upsertWorkflowId(launched.upsertId)).result() };
  });

  // The row is committed: the caller is told so, and the upsert is the queue's to finish.
  expect(enqueued).toBe("accepted");
  expect(result).toEqual({ status: "indexed", textBytes: 24 });
  expect(core.calls).toBe(1);
  expect(await getDocumentUpsert(deps, { workspaceId, dataSourceId, documentId: "notion-page-1" })).toEqual({
    status: "indexed",
    textBytes: 24,
    attempts: 1,
    failureCode: null,
  });
});

// fails if: an upsert whose row was committed by a process that died before the launch stays queued for good
it("an upsert committed by a process that died before its launch is launched by the recovery and reaches the Core", async () => {
  const dying = new DyingLauncher();
  void enqueueUpsert(testDeps({ db, bucket, coreUrl: core.url, launcher: dying }), documentOf("Friday, as planned."));
  const { upsertId } = await dying.reached;
  const restarted = restartedAfter(60_000);
  const worker = await upsertWorkerFor(env, restarted);

  const { recovered, result } = await worker.runUntil(async () => {
    const recovered = await recoverUpsertLaunches(restarted);
    const handle = env.client.workflow.getHandle(upsertWorkflowId(upsertId));
    return { recovered, result: await handle.result().catch(() => "never launched") };
  });

  expect(recovered).toEqual({ launched: 1, uncertain: 0 });
  expect(result).toEqual({ status: "indexed", textBytes: 24 });
  expect(core.calls).toBe(1);
});

// fails if: the recovery launches an upsert whose own launch may still be under way
it("the recovery leaves alone an upsert committed a moment ago", async () => {
  const dying = new DyingLauncher();
  void enqueueUpsert(testDeps({ db, bucket, coreUrl: core.url, launcher: dying }), documentOf("Friday, as planned."));
  await dying.reached;

  expect(await recoverUpsertLaunches(restartedAfter(0))).toEqual({ launched: 0, uncertain: 0 });
});

/** The real launcher, keeping what it was asked to start. */
class RecordingLauncher implements UpsertLauncher {
  readonly inputs: UpsertWorkflowInput[] = [];
  /** The ids of the upserts it was asked to start. */
  get launched(): string[] {
    return this.inputs.map((input) => input.upsertId);
  }
  async launch(input: UpsertWorkflowInput): Promise<void> {
    this.inputs.push(input);
    await temporal.launch(input);
  }
  readonly close = nothingToClose;
}

// fails if: the recovery launches again an upsert whose launch Temporal already confirmed
it("the recovery launches only the upsert whose launch was never confirmed", async () => {
  const dying = new DyingLauncher();
  void enqueueUpsert(testDeps({ db, bucket, coreUrl: core.url, launcher: dying }), documentOf("Friday, as planned."));
  const lost = await dying.reached;
  const recording = new RecordingLauncher();
  const restarted = { ...restartedAfter(60_000), launcher: recording };
  // Both still queued when the recovery runs: no worker has taken either.
  const confirmed = await enqueueUpsert(
    testDeps({ db, bucket, coreUrl: core.url, launcher: temporal }),
    documentOf("Monday, as planned.", { documentId: "notion-page-2" }),
  );

  const recovered = await recoverUpsertLaunches(restarted);
  const worker = await upsertWorkerFor(env, restarted);
  await worker.runUntil(async () => {
    await env.client.workflow.getHandle(upsertWorkflowId(confirmed.upsertId)).result();
    await env.client.workflow.getHandle(upsertWorkflowId(lost.upsertId)).result();
  });

  expect(recovered).toEqual({ launched: 1, uncertain: 0 });
  expect(recording.launched).toEqual([lost.upsertId]);
  expect(core.calls).toBe(2);
});

// fails if: the recovery's start of an upsert whose first launch Temporal accepted makes a second run, calls the Core a
// second time, or is not taken as the confirmation it is
it("an upsert whose accepted launch lost its answer runs once when the recovery launches it again", async () => {
  const lost = new LostConfirmationLauncher();
  const recoveries: LaunchRecovery[] = [];
  const restarted = {
    ...testDeps({ db, bucket, coreUrl: core.url, launcher: temporal, recoveries }),
    clock: { now: () => new Date(Date.now() + 60_000) },
  };
  const worker = await upsertWorkerFor(env, restarted);

  const { first, again, recovered, afterwards } = await worker.runUntil(async () => {
    await enqueueUpsert(testDeps({ db, bucket, coreUrl: core.url, launcher: lost }), documentOf("Friday, as planned."));
    const [launched] = lost.launched;
    if (launched === undefined) throw new Error("the upsert was never launched");
    const handle = env.client.workflow.getHandle(upsertWorkflowId(launched.upsertId));
    const first = (await handle.describe()).runId;
    const recovered = await recoverUpsertLaunches(restarted);
    await handle.result();
    return {
      first,
      again: (await handle.describe()).runId,
      recovered,
      afterwards: await recoverUpsertLaunches(restarted),
    };
  });

  expect(again).toBe(first);
  expect(recovered).toEqual({ launched: 1, uncertain: 0 });
  // Confirmed by the recovery's start: nothing is left for a later round.
  expect(afterwards).toEqual({ launched: 0, uncertain: 0 });
  expect(recoveries.map(({ unconfirmed }) => unconfirmed)).toEqual([0, 0]);
  expect(core.calls).toBe(1);
});

/** The real launcher, held at its first call until `release`: the window in which another replica runs. */
class GatedLauncher implements UpsertLauncher {
  readonly launched: string[] = [];
  readonly #gate = Promise.withResolvers<void>();
  readonly #reached = Promise.withResolvers<void>();
  /** Resolves once the launcher was called: its replica has taken the row. */
  readonly reached = this.#reached.promise;
  async launch(input: UpsertWorkflowInput): Promise<void> {
    this.launched.push(input.upsertId);
    this.#reached.resolve();
    await this.#gate.promise;
    await temporal.launch(input);
  }
  release(): void {
    this.#gate.resolve();
  }
  readonly close = nothingToClose;
}

// fails if: two replicas recovering at once both take the same upsert, or it runs twice
it("two replicas recovering the same upsert at once launch it once, and it runs once", async () => {
  const dying = new DyingLauncher();
  void enqueueUpsert(testDeps({ db, bucket, coreUrl: core.url, launcher: dying }), documentOf("Friday, as planned."));
  const { upsertId } = await dying.reached;
  const gated = new GatedLauncher();
  const recording = new RecordingLauncher();
  const replicaA = { ...restartedAfter(60_000), db: testDb(), launcher: gated };
  const replicaB = { ...restartedAfter(60_000), db: testDb(), launcher: recording };
  try {
    const worker = await upsertWorkerFor(env, replicaA);

    const { a, b, result } = await worker.runUntil(async () => {
      const a = recoverUpsertLaunches(replicaA);
      await gated.reached;
      // A holds the row, its launch not yet sent: B runs a whole round in that window.
      const b = await recoverUpsertLaunches(replicaB);
      gated.release();
      return { a: await a, b, result: await env.client.workflow.getHandle(upsertWorkflowId(upsertId)).result() };
    });

    expect(a).toEqual({ launched: 1, uncertain: 0 });
    expect(b).toEqual({ launched: 0, uncertain: 0 });
    expect([...gated.launched, ...recording.launched]).toEqual([upsertId]);
    expect(result).toEqual({ status: "indexed", textBytes: 24 });
    expect(core.calls).toBe(1);
  } finally {
    await Promise.all([closeDb(replicaA.db), closeDb(replicaB.db)]);
  }
});

// fails if: an uploaded file whose upsert was recovered points at another upsert, or is listed without the end of the
// one that took its text to the Core
it("an uploaded file whose launch was lost keeps its upsert, and is listed indexed after the recovery", async () => {
  const dying = new DyingLauncher();
  const connectionId = "0199e5c2-0000-7000-8000-0000000000c1";
  void storeFile(testDeps({ db, bucket, coreUrl: core.url, launcher: dying }), {
    workspaceId,
    connectionId,
    dataSourceId,
    name: "Plan.md",
    kind: "md",
    bytes: new TextEncoder().encode("# Plan\n\nFriday, as planned."),
  });
  const { upsertId } = await dying.reached;
  const queued = await listFiles({ db }, { workspaceId, connectionId });
  const recording = new RecordingLauncher();
  const restarted = { ...restartedAfter(60_000), launcher: recording };
  const worker = await upsertWorkerFor(env, restarted);

  await worker.runUntil(async () => {
    await recoverUpsertLaunches(restarted);
    await env.client.workflow.getHandle(upsertWorkflowId(upsertId)).result();
  });
  const listed = await listFiles({ db }, { workspaceId, connectionId });

  expect(recording.launched).toEqual([upsertId]);
  expect(queued.map((file) => [file.name, file.status])).toEqual([["Plan.md", "queued"]]);
  expect(listed.map((file) => [file.id, file.name, file.status])).toEqual([[queued[0]?.id, "Plan.md", "indexed"]]);
  expect(core.kept.map((document) => document.document_id)).toEqual([toPublicId("file", queued[0]?.id ?? "")]);
});

// fails if: the recovery launches an upsert in another workspace than its own, or one workspace reads the other's
it("the recovery launches each upsert in its own workspace, with two workspaces", async () => {
  const otherWorkspaceId = "0199e5c2-0000-7000-8000-0000000000a2";
  const dyingA = new DyingLauncher();
  const dyingB = new DyingLauncher();
  void enqueueUpsert(testDeps({ db, bucket, coreUrl: core.url, launcher: dyingA }), documentOf("Friday, as planned."));
  void enqueueUpsert(
    testDeps({ db, bucket, coreUrl: core.url, launcher: dyingB }),
    documentOf("Monday, as planned.", { workspaceId: otherWorkspaceId, documentId: "notion-page-2" }),
  );
  const [a, b] = await Promise.all([dyingA.reached, dyingB.reached]);
  const recording = new RecordingLauncher();
  const restarted = { ...restartedAfter(60_000), launcher: recording };
  const worker = await upsertWorkerFor(env, restarted);

  const recovered = await worker.runUntil(async () => {
    const recovered = await recoverUpsertLaunches(restarted);
    await env.client.workflow.getHandle(upsertWorkflowId(a.upsertId)).result();
    await env.client.workflow.getHandle(upsertWorkflowId(b.upsertId)).result();
    return recovered;
  });

  expect(recovered).toEqual({ launched: 2, uncertain: 0 });
  expect(Object.fromEntries(recording.inputs.map((input) => [input.upsertId, input.workspaceId]))).toEqual({
    [a.upsertId]: workspaceId,
    [b.upsertId]: otherWorkspaceId,
  });
  const pageOfA = { dataSourceId, documentId: "notion-page-1" };
  const pageOfB = { dataSourceId, documentId: "notion-page-2" };
  expect(await getDocumentUpsert(restarted, { workspaceId, ...pageOfA })).toMatchObject({ status: "indexed" });
  expect(await getDocumentUpsert(restarted, { workspaceId: otherWorkspaceId, ...pageOfB })).toMatchObject({
    status: "indexed",
  });
  expect(await getDocumentUpsert(restarted, { workspaceId, ...pageOfB })).toBeUndefined();
  expect(await getDocumentUpsert(restarted, { workspaceId: otherWorkspaceId, ...pageOfA })).toBeUndefined();
  expect(
    core.kept
      .map((kept) => [kept.workspace_id, kept.sections[0]?.content])
      .sort(([x], [y]) => String(x).localeCompare(String(y))),
  ).toEqual([
    [toPublicId("workspace", workspaceId), "Friday, as planned."],
    [toPublicId("workspace", otherWorkspaceId), "Monday, as planned."],
  ]);
});

// fails if: a service that starts again after a crash leaves for later, or never, the upserts the crash left unlaunched
it("the service runs a round of the recovery as it starts, and stops after the round under way", async () => {
  const dying = new DyingLauncher();
  void enqueueUpsert(testDeps({ db, bucket, coreUrl: core.url, launcher: dying }), documentOf("Friday, as planned."));
  const { upsertId } = await dying.reached;
  const recoveries: LaunchRecovery[] = [];
  const restarted = {
    ...testDeps({ db, bucket, coreUrl: core.url, launcher: temporal, recoveries }),
    clock: { now: () => new Date(Date.now() + 60_000) },
  };
  const worker = await upsertWorkerFor(env, restarted);

  const result = await worker.runUntil(async () => {
    // A round every hour: only the one at the start can launch the upsert within this test.
    await startLaunchRecovery(restarted, 3_600_000).stop();
    const handle = env.client.workflow.getHandle(upsertWorkflowId(upsertId));
    return handle.result().catch(() => "never launched");
  });

  expect(recoveries).toEqual([{ launched: 1, uncertain: 0, unconfirmed: 0, oldestUnconfirmedMs: 0 }]);
  expect(result).toEqual({ status: "indexed", textBytes: 24 });
});
