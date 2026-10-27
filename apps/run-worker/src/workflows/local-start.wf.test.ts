import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { runWorkflowId } from "@agora/contracts";
import {
  createTemporalRunLauncher,
  listRoomEvents,
  postMessage,
  queueRuns,
  removeRoomMember,
  stopRun,
} from "@agora/domain";
import {
  FakeAgentRuntime,
  makeTestDeps,
  memberOfRoom,
  roomWithAgent,
  testWorkerConnections,
} from "@agora/domain/testing";
import { defaultPayloadConverter } from "@temporalio/common";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { defaultSettings, runWorkerFor, startTemporal, untilStarted } from "../testing/temporal.ts";

let env: TestWorkflowEnvironment;
let launcher: ReturnType<typeof createTemporalRunLauncher>;
beforeAll(async () => {
  env = await startTemporal();
  launcher = createTemporalRunLauncher({ address: env.address, namespace: env.namespace ?? "default" });
});

// fails if: a worker loss after either local commit schedules the step remotely, duplicates working or posts twice
it.each(["markRunWorking", "beginGeneration"] as const)(
  "a worker killed after %s commits repeats locally without duplicate events",
  async (step) => {
    const deps = makeTestDeps();
    const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, {
      subject: "google-ada",
      email: "ada@acme.test",
      name: "Ada",
    });
    const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
    if (!run) throw new Error("No run was queued");
    const request = {
      runId: run.runId,
      roomId,
      agentId,
      workspaceId: owner.workspaceId,
      requestedBy: owner.userId,
      role: owner.role,
    };
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(new URL("../testing/doomed-local-worker.ts", import.meta.url)),
        JSON.stringify({
          address: env.address,
          namespace: env.namespace ?? "default",
          ...testWorkerConnections(),
          settings: defaultSettings(),
          step,
        }),
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    const exited = once(child, "exit");
    const lines = createInterface({ input: child.stdout });
    const ready = Promise.withResolvers<void>();
    const committed = Promise.withResolvers<void>();
    lines.on("line", (line) => {
      if (line === "ready") ready.resolve();
      if (line === "committed") committed.resolve();
    });
    try {
      await ready.promise;
      await launcher.launch(request);
      await committed.promise;
      const handle = env.client.workflow.getHandle(runWorkflowId(run.runId));
      expect((await handle.describe()).raw.pendingActivities ?? []).toEqual([]);
      child.kill("SIGKILL");
      await exited;
      const survivor = new FakeAgentRuntime().willReply("Only once");
      const worker = await runWorkerFor(env, survivor, { deps });
      await expect(worker.runUntil(handle.result())).resolves.toEqual({ outcome: "posted" });
      const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
      if (!log.ok) throw new Error(log.error.code);
      expect(
        log.value.events.flatMap((event) => (event.type === "run.state_changed" ? [event.payload.status] : [])),
      ).toEqual(["queued", "working", "done"]);
      expect(
        log.value.events.flatMap((event) =>
          event.type === "message.posted" && event.author.type === "agent" ? [event.payload.text] : [],
        ),
      ).toEqual(["Only once"]);
      expect(survivor.calls).toHaveLength(1);
    } finally {
      child.kill("SIGKILL");
      await exited;
      lines.close();
    }
  },
);
afterAll(async () => {
  await launcher?.close();
  await env?.teardown();
});

// fails if: moving G0 locally bypasses the requester's access check, pays the model or changes the existing outcome
it("a requester removed before generation ends requester_lost_access without generating or posting", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, {
    subject: "google-ada",
    email: "ada@acme.test",
    name: "Ada",
  });
  const member = await memberOfRoom(deps, owner, roomId, {
    subject: "google-bea",
    email: "bea@acme.test",
    name: "Bea",
  });
  const posted = await postMessage(deps, member, { roomId, eventId: crypto.randomUUID(), text: "@Atlas sum it up" });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, member, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("No run was queued");
  const removed = await removeRoomMember(deps, owner, { roomId, userId: member.userId, eventId: crypto.randomUUID() });
  expect(removed.ok).toBe(true);
  const request = {
    runId: run.runId,
    roomId,
    agentId,
    workspaceId: member.workspaceId,
    requestedBy: member.userId,
    role: member.role,
  };
  const runtime = new FakeAgentRuntime();
  const worker = await runWorkerFor(env, runtime, { deps, settings: { modelMaxAttempts: 1 } });
  await expect(
    worker.runUntil(async () => {
      await launcher.launch(request);
      await untilStarted(env, run.runId);
      return env.client.workflow.getHandle(runWorkflowId(run.runId)).result();
    }),
  ).resolves.toEqual({ outcome: "requester_lost_access" });
  expect(runtime.calls).toEqual([]);
  const log = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  expect(log.value.events.filter((event) => event.type === "message.posted" && event.author.type === "agent")).toEqual(
    [],
  );
});

// fails if: the local ApplicationFailure of a removed run is treated as a workflow failure instead of its outcome
it("a run removed before its local startup ends removed without generating", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, {
    subject: "google-ada",
    email: "ada@acme.test",
    name: "Ada",
  });
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("No run was queued");
  const request = {
    runId: run.runId,
    roomId,
    agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  };
  const stopped = await stopRun(deps, owner, { roomId, runId: run.runId, eventId: crypto.randomUUID() });
  expect(stopped.ok).toBe(true);
  const runtime = new FakeAgentRuntime();
  const worker = await runWorkerFor(env, runtime, { deps });
  await expect(
    worker.runUntil(async () => {
      await launcher.launch(request);
      await untilStarted(env, run.runId);
      return env.client.workflow.getHandle(runWorkflowId(run.runId)).result();
    }),
  ).resolves.toEqual({ outcome: "removed_from_queue" });
  expect(runtime.calls).toEqual([]);
});

// fails if: either short startup step takes a matching round trip instead of recording a local activity marker
it("the run becomes working and begins generation locally, keeping the model and post as remote activities", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, {
    subject: "google-ada",
    email: "ada@acme.test",
    name: "Ada",
  });
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("No run was queued");
  const request = {
    runId: run.runId,
    roomId,
    agentId,
    workspaceId: owner.workspaceId,
    requestedBy: owner.userId,
    role: owner.role,
  };
  const worker = await runWorkerFor(env, new FakeAgentRuntime().willReply("A single reply"), { deps });
  const history = await worker.runUntil(async () => {
    await launcher.launch(request);
    await untilStarted(env, request.runId);
    const handle = env.client.workflow.getHandle(runWorkflowId(request.runId));
    expect(await handle.result()).toEqual({ outcome: "posted" });
    return handle.fetchHistory();
  });
  const local = (history.events ?? []).flatMap((event) => {
    const marker = event.markerRecordedEventAttributes;
    const payload = marker?.details?.data?.payloads?.[0];
    if (marker?.markerName !== "core_local_activity" || !payload) return [];
    return [defaultPayloadConverter.fromPayload<{ activity_type: string }>(payload).activity_type];
  });
  expect(local).toEqual(["runSettings", "markRunWorking", "beginGeneration"]);
  expect(
    (history.events ?? []).flatMap((event) => event.activityTaskScheduledEventAttributes?.activityType?.name ?? []),
  ).toEqual(["generateReplyV3", "postGatedReplyV3"]);
});
