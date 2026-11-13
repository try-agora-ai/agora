import { randomUUID } from "node:crypto";
import { routineScheduleId } from "@agora/contracts";
import { createRoutine, createTemporalRoutineScheduler, listRoomEvents, pauseRoutine } from "@agora/domain";
import { FakeAgentRuntime, makeTestDeps, roomWithAgent } from "@agora/domain/testing";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runWorkerFor, startTemporal } from "../testing/temporal.ts";

// ADR-0117: a Routine's Temporal Schedule, saved by the real adapter, starts `routineFireWorkflow`, whose activity
// sends the request to the Room once per firing.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

let env: TestWorkflowEnvironment;
let scheduler: ReturnType<typeof createTemporalRoutineScheduler>;
beforeAll(async () => {
  env = await startTemporal();
  scheduler = createTemporalRoutineScheduler({ address: env.address, namespace: env.namespace ?? "default" });
});
afterAll(async () => {
  await scheduler?.close();
  await env?.teardown();
});

// fails if: the schedule does not start the workflow, the workflow does not reach the activity, or the activity does
// not send the Routine's request in its creator's name
it("a firing of the schedule sends the Routine's request to the Room", async () => {
  const base = makeTestDeps();
  const deps = { ...base, routineScheduler: scheduler };
  const { owner, roomId, agentId } = await roomWithAgent(base, ada, "hello");
  const created = await createRoutine(deps, owner, {
    name: "Daily standup",
    agentId,
    roomId,
    instructions: "Summarize yesterday.",
    trigger: { type: "schedule", cron: "0 9 * * 1-5", timezone: "America/Sao_Paulo" },
  });
  if (!created.ok) throw new Error(created.error.code);
  const routineId = created.value.routine.id;
  const worker = await runWorkerFor(env, new FakeAgentRuntime(), { deps: base });

  const requests = async () => {
    const log = await listRoomEvents(base, owner, { roomId, limit: 50 });
    if (!log.ok) throw new Error(log.error.code);
    return log.value.events.flatMap((event) =>
      event.type === "message.posted" && event.payload.routine ? [event.payload.text] : [],
    );
  };
  await worker.runUntil(async () => {
    await env.client.schedule.getHandle(routineScheduleId(routineId)).trigger();
    await expect.poll(requests, { timeout: 30_000 }).toEqual(["@Atlas Summarize yesterday."]);
  });

  expect(base.runLauncher.launched.map((run) => [run.agentId, run.requestedBy])).toEqual([[agentId, owner.userId]]);
  expect(created.value.routine.nextRunAt).not.toBe(null);
});

// fails if: pausing a Routine leaves its schedule running, or a paused schedule still answers a next firing
it("a paused Routine's schedule is paused and shows no next firing", async () => {
  const base = makeTestDeps();
  const deps = { ...base, routineScheduler: scheduler };
  const { owner, roomId, agentId } = await roomWithAgent(base, { ...ada, subject: `google-${randomUUID()}` }, "hi");
  const created = await createRoutine(deps, owner, {
    name: "Weekly",
    agentId,
    roomId,
    instructions: "Report.",
    trigger: { type: "schedule", cron: "0 9 * * 1", timezone: "UTC" },
  });
  if (!created.ok) throw new Error(created.error.code);
  const routineId = created.value.routine.id;

  const paused = await pauseRoutine(deps, owner, routineId);

  const described = await env.client.schedule.getHandle(routineScheduleId(routineId)).describe();
  expect([described.state.paused, paused.ok && paused.value.nextRunAt]).toEqual([true, null]);
});
