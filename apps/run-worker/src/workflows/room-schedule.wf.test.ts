import {
  RUN_PARKED_SIGNAL,
  RUN_RESUME_SIGNAL,
  RUN_TASK_QUEUE,
  type RunRequest,
  roomScheduleWorkflowId,
  runWorkflowId,
  SLOT_GRANTED_SIGNAL,
} from "@agora/contracts";
import { createTemporalRunLauncher } from "@agora/domain";
import { defaultPayloadConverter } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, expect, it } from "vitest";
import { temporalExecutable } from "../../../../tests/config.ts";
import type { RunActivities } from "../activities/index.ts";
import type { RunSettings } from "../config.ts";
import { defaultSettings, noApprovals, startTemporal } from "../testing/temporal.ts";
import { workflowsPath } from "../worker.ts";

// #383: every run enters through its Room's schedule, which starts a run when its agent is free and the Room has
// fewer than ROOM_MAX_ACTIVE_RUNS working. A workflow test: the activities are fakes, each run's model turn held until
// the test lets it go.

let env: TestWorkflowEnvironment;
let launcher: ReturnType<typeof createTemporalRunLauncher>;
// A server that suggests continuing as new after every event: the schedule continues after each run it starts.
let continuing: TestWorkflowEnvironment;
let continuingLauncher: ReturnType<typeof createTemporalRunLauncher>;
beforeAll(async () => {
  [env, continuing] = await Promise.all([
    startTemporal(),
    TestWorkflowEnvironment.createLocal({
      server: {
        executable: temporalExecutable(),
        extraArgs: ["--dynamic-config-value", "limit.historyCount.suggestContinueAsNew=1"],
      },
    }),
  ]);
  launcher = createTemporalRunLauncher({ address: env.address, namespace: env.namespace ?? "default" });
  continuingLauncher = createTemporalRunLauncher({
    address: continuing.address,
    namespace: continuing.namespace ?? "default",
  });
});
afterAll(async () => {
  await Promise.all([launcher?.close(), continuingLauncher?.close()]);
  await Promise.all([env?.teardown(), continuing?.teardown()]);
});

let rooms = 0;

/**
 * A Room of its own for each call, in the workspace `workspace`, and the requests for its agents: ids only, as every
 * run request.
 */
function roomOf(workspace = 0) {
  rooms += 1;
  const room = String(rooms).padStart(4, "0");
  let runs = 0;
  return (agent: number): RunRequest => {
    runs += 1;
    return {
      runId: `0199e5c2-0000-7000-8000-38300${room}${String(runs).padStart(3, "0")}`,
      roomId: `0199e5c2-0000-7000-8000-38301${room}000`,
      agentId: `0199e5c2-0000-7000-8000-3830200000${String(agent).padStart(2, "0")}`,
      workspaceId: `0199e5c2-0000-7000-8000-3830300000${String(workspace).padStart(2, "0")}`,
      requestedBy: "0199e5c2-0000-7000-8000-383040000000",
      role: "member",
    };
  };
}

/**
 * The activities of runs whose model turn waits until the test calls `finish(runId)`: `working` lists the runs that
 * became working, in order.
 */
function heldRuns(settings: Partial<RunSettings> = {}) {
  const working: string[] = [];
  const held = new Map<string, PromiseWithResolvers<void>>();
  const gate = (runId: string) => {
    const existing = held.get(runId);
    if (existing) return existing;
    const created = Promise.withResolvers<void>();
    held.set(runId, created);
    return created;
  };
  const activities: RunActivities = {
    ...noApprovals(() => activities),
    runSettings: async () => ({ ...defaultSettings(), ...settings }),
    markRunWorking: async (request) => {
      working.push(request.runId);
    },
    generateReply: async (request) => {
      await gate(request.runId).promise;
      return {
        kind: "reply",
        text: "Friday.",
        usage: {
          known: true,
          inputTokens: 1000,
          outputTokens: 500,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 1500,
          costUsd: 0.006,
        },
        cost: { microUsd: 6000, complete: true },
      };
    },
    postReply: async () => ({ outcome: "posted" }),
    beginGeneration: async () => ({ permissionsVersion: 1 }),
    beginRedoneGeneration: async () => ({ permissionsVersion: 1 }),
    postGatedReply: async () => ({ outcome: "posted" }),
    postGatedReplyV2: async () => ({ outcome: "posted" }),
    postGatedReplyV3: async () => ({ outcome: "posted" }),
    endCancelledRun: async () => ({ outcome: "partial_posted" }),
    endRun: async (_request, outcome) => ({ outcome }),
    checkReply: async () => undefined,
  };
  const releaseAll = () => {
    for (const { resolve } of held.values()) resolve();
  };
  return { activities, working, finish: (runId: string) => gate(runId).resolve(), releaseAll };
}

/**
 * Runs `steps` on the worker. A failing step lets every held run go: the worker stops only once its activities end,
 * and the test then shows the step's failure instead of its own timeout.
 */
async function whileHeld(worker: Worker, releaseAll: () => void, steps: () => Promise<void>): Promise<void> {
  await worker.runUntil(async () => {
    try {
      await steps();
    } catch (error) {
      releaseAll();
      throw error;
    }
  });
}

async function workerWith(activities: RunActivities, on: TestWorkflowEnvironment = env): Promise<Worker> {
  return Worker.create({
    connection: on.nativeConnection,
    namespace: on.namespace ?? "default",
    taskQueue: RUN_TASK_QUEUE,
    workflowsPath,
    activities,
  });
}

/** Whether the run's workflow was started. */
const started = (request: RunRequest, on: TestWorkflowEnvironment = env) =>
  on.client.workflow
    .getHandle(runWorkflowId(request.runId))
    .describe()
    .then(
      () => true,
      () => false,
    );

/** Resolves once the runs became working, in any order. */
async function untilWorking(working: string[], requests: RunRequest[]): Promise<void> {
  await expect.poll(() => requests.every((request) => working.includes(request.runId)), { timeout: 30_000 }).toBe(true);
}

const result = (request: RunRequest, on: TestWorkflowEnvironment = env) =>
  on.client.workflow.getHandle(runWorkflowId(request.runId)).result();

// fails if: a second request to an agent already working in the Room starts beside the first instead of waiting
it("a second request to the same agent waits queued until the first ends, then works", async () => {
  const request = roomOf();
  const first = request(1);
  const second = request(1);
  // Another agent, asked after the second: once its run is started, the schedule has seen the second.
  const other = request(2);
  const { activities, working, finish } = heldRuns();
  const worker = await workerWith(activities);

  await worker.runUntil(async () => {
    for (const run of [first, second, other]) await launcher.launch(run);
    await untilWorking(working, [first, other]);

    expect(await started(second)).toBe(false);
    finish(first.runId);
    await result(first);
    await untilWorking(working, [second]);
    finish(second.runId);
    finish(other.runId);
    await Promise.all([result(second), result(other)]);
  });

  // The first and the other run start together, in either order; the second, only after the first ended.
  expect(working.slice(2)).toEqual([second.runId]);
});

// fails if: two agents mentioned in the same message do not work at the same time
it("two agents asked in the same message work at the same time", async () => {
  const request = roomOf();
  const atlas = request(1);
  const analyst = request(2);
  const { activities, working, finish } = heldRuns();
  const worker = await workerWith(activities);

  await worker.runUntil(async () => {
    await Promise.all([launcher.launch(atlas), launcher.launch(analyst)]);
    // Neither has finished: both are working together.
    await untilWorking(working, [atlas, analyst]);
    finish(atlas.runId);
    finish(analyst.runId);
    await Promise.all([result(atlas), result(analyst)]);
  });

  expect(working).toHaveLength(2);
});

// fails if: a fourth agent works beside three others in the same Room, or a Room's full schedule holds up a run of
// another Room, of another workspace
it("with three agents working in a Room, a fourth waits until one ends, and a run of another Room does not", async () => {
  const request = roomOf();
  const [one, two, three, fourth] = [request(1), request(2), request(3), request(4)];
  const elsewhere = roomOf(1)(4);
  const { activities, working, finish } = heldRuns();
  const worker = await workerWith(activities);

  await worker.runUntil(async () => {
    for (const run of [one, two, three, fourth]) await launcher.launch(run);
    await launcher.launch(elsewhere);
    await untilWorking(working, [one, two, three, elsewhere]);

    expect(await started(fourth)).toBe(false);
    finish(two.runId);
    await result(two);
    await untilWorking(working, [fourth]);
    for (const run of [one, three, fourth, elsewhere]) finish(run.runId);
    await Promise.all([one, three, fourth, elsewhere].map((run) => result(run)));
  });

  expect(working.slice(4)).toEqual([fourth.runId]);
});

/** The names of the signals the run's workflow received. */
async function signalsOf(request: RunRequest): Promise<string[]> {
  const history = await env.client.workflow.getHandle(runWorkflowId(request.runId)).fetchHistory();
  return (history.events ?? []).flatMap((event) => {
    const name = event.workflowExecutionSignaledEventAttributes?.signalName;
    return name ? [name] : [];
  });
}

// fails if: a run waiting for an approval keeps its agent or its place in the Room, or one whose decision came waits
// behind requests that were already waiting instead of going ahead of them
it("a parked run frees its agent and the Room, and on resuming goes ahead of the waiting runs", async () => {
  const request = roomOf();
  const [atlas, analyst, writer, critic] = [request(1), request(2), request(3), request(4)];
  const { activities, working, finish } = heldRuns();
  const worker = await workerWith(activities);
  const schedule = env.client.workflow.getHandle(roomScheduleWorkflowId(atlas.roomId));

  await worker.runUntil(async () => {
    for (const run of [atlas, analyst, writer, critic]) await launcher.launch(run);
    await untilWorking(working, [atlas, analyst, writer]);
    expect(await started(critic)).toBe(false);

    // Atlas goes to wait for an approval: its place goes to the critic, and Atlas takes a new request.
    await schedule.signal(RUN_PARKED_SIGNAL, atlas.runId, 1);
    await untilWorking(working, [critic]);
    const again = request(1);
    await launcher.launch(again);
    await schedule.signal(RUN_RESUME_SIGNAL, atlas.runId, 1);
    // The Room is full: neither the resumed run nor the new request has a place yet.
    expect(await signalsOf(atlas)).toEqual([]);

    finish(analyst.runId);
    await result(analyst);
    await expect.poll(() => signalsOf(atlas), { timeout: 30_000 }).toEqual([SLOT_GRANTED_SIGNAL]);
    expect(await started(again)).toBe(false);

    finish(atlas.runId);
    await result(atlas);
    await untilWorking(working, [again]);
    for (const run of [writer, critic, again]) finish(run.runId);
    await Promise.all([writer, critic, again].map((run) => result(run)));
  });
});

// fails if: a copy of a run's park, arriving after the run got its place back, frees its agent again (the review's
// first round: two runs of the same agent working)
it("a park sent again after the run got its place back frees nothing", async () => {
  const request = roomOf();
  const [atlas, again] = [request(1), request(1)];
  const { activities, working, finish, releaseAll } = heldRuns();
  const worker = await workerWith(activities);
  const schedule = env.client.workflow.getHandle(roomScheduleWorkflowId(atlas.roomId));

  await whileHeld(worker, releaseAll, async () => {
    await launcher.launch(atlas);
    await untilWorking(working, [atlas]);
    await schedule.signal(RUN_PARKED_SIGNAL, atlas.runId, 1);
    await launcher.launch(again);
    await untilWorking(working, [again]);
    await schedule.signal(RUN_RESUME_SIGNAL, atlas.runId, 1);
    finish(again.runId);
    await result(again);
    await expect.poll(() => signalsOf(atlas), { timeout: 30_000 }).toEqual([SLOT_GRANTED_SIGNAL]);

    const third = request(1);
    await launcher.launch(third);
    await schedule.signal(RUN_PARKED_SIGNAL, atlas.runId, 1);
    // Another agent, asked after the copy: once its run works, the schedule has seen the copy.
    const other = request(2);
    await launcher.launch(other);
    await untilWorking(working, [other]);
    expect(await started(third)).toBe(false);

    finish(atlas.runId);
    await result(atlas);
    await untilWorking(working, [third]);
    finish(third.runId);
    finish(other.runId);
    await Promise.all([result(third), result(other)]);
  });
});

// fails if: a run's resume that arrives before its park is lost, leaving the run parked with places free (the
// review's first round)
it("a resume that arrives before its park gives the run its place back once the park arrives", async () => {
  const request = roomOf();
  const atlas = request(1);
  const { activities, working, finish, releaseAll } = heldRuns();
  const worker = await workerWith(activities);
  const schedule = env.client.workflow.getHandle(roomScheduleWorkflowId(atlas.roomId));

  await whileHeld(worker, releaseAll, async () => {
    await launcher.launch(atlas);
    await untilWorking(working, [atlas]);
    await schedule.signal(RUN_RESUME_SIGNAL, atlas.runId, 1);
    await schedule.signal(RUN_PARKED_SIGNAL, atlas.runId, 1);

    await expect.poll(() => signalsOf(atlas), { timeout: 30_000 }).toEqual([SLOT_GRANTED_SIGNAL]);
    finish(atlas.runId);
    await result(atlas);
  });
});

// fails if: a run that ends without telling the schedule (terminated) keeps its agent busy, though it is a child of
// the schedule's execution
it("a run terminated frees its agent for the next request", async () => {
  const request = roomOf();
  const [first, second] = [request(1), request(1)];
  const { activities, working, finish, releaseAll } = heldRuns();
  const worker = await workerWith(activities);

  await whileHeld(worker, releaseAll, async () => {
    for (const run of [first, second]) await launcher.launch(run);
    await untilWorking(working, [first]);
    await env.client.workflow.getHandle(runWorkflowId(first.runId)).terminate();
    // Its model turn, still held, ends too: the worker stops only once its activities end.
    finish(first.runId);

    await untilWorking(working, [second]);
    finish(second.runId);
    await result(second);
  });
});

/** The argument each execution of the Room's schedule started with, along the chain of its continuations. */
async function inputsOfSchedule(on: TestWorkflowEnvironment, roomId: string, runId: string | undefined) {
  const inputs: unknown[] = [];
  for (let next = runId; next; ) {
    const events =
      (await on.client.workflow.getHandle(roomScheduleWorkflowId(roomId), next).fetchHistory()).events ?? [];
    const payloads = events[0]?.workflowExecutionStartedEventAttributes?.input?.payloads ?? [];
    inputs.push(payloads.map((payload) => defaultPayloadConverter.fromPayload(payload))[0]);
    next = events.at(-1)?.workflowExecutionContinuedAsNewEventAttributes?.newExecutionRunId ?? undefined;
  }
  return inputs;
}

// fails if: a run started before the schedule continued as new keeps its agent busy after it ends (the run does not
// tell the schedule), or the state the schedule continues with loses a waiting run or carries more than ids
it("after the schedule continues as new, a run that ends frees its agent, and the state holds only ids", async () => {
  const request = roomOf();
  const first = request(1);
  const second = request(1);
  const { activities, working, finish } = heldRuns();
  // Both wait in the schedule's first task, sent before any worker runs.
  for (const run of [first, second]) await continuingLauncher.launch(run);
  const opened = await continuing.client.workflow.getHandle(roomScheduleWorkflowId(first.roomId)).describe();
  const worker = await workerWith(activities, continuing);

  await worker.runUntil(async () => {
    await untilWorking(working, [first]);
    expect(await started(second, continuing)).toBe(false);
    finish(first.runId);
    await result(first, continuing);
    await untilWorking(working, [second]);
    finish(second.runId);
    await result(second, continuing);
    await continuing.client.workflow.getHandle(roomScheduleWorkflowId(first.roomId)).result();
  });

  const held = (run: RunRequest) => ({ runId: run.runId, agentId: run.agentId });
  expect(await inputsOfSchedule(continuing, first.roomId, opened.runId)).toEqual([
    undefined,
    { waiting: [{ request: second }], resuming: [], active: [held(first)], parked: [] },
    { waiting: [], resuming: [], active: [held(second)], parked: [] },
  ]);
});

// fails if: a run sent again while it waits is started twice, the sweep is told a waiting run was lost, or a run
// launched again after it ended runs the agent again
it("a run sent again, waiting or ended, runs once, and a waiting run counts as launched", async () => {
  const request = roomOf();
  const first = request(1);
  const second = request(1);
  const { activities, working, finish } = heldRuns();
  const worker = await workerWith(activities);

  await worker.runUntil(async () => {
    for (const run of [first, second, second]) await launcher.launch(run);
    await untilWorking(working, [first]);

    // ADR-0034: the sweep asks before launching again a run still queued.
    expect(await launcher.isLaunched(second)).toBe(true);
    expect(await launcher.isLaunched(request(1))).toBe(false);
    finish(first.runId);
    finish(second.runId);
    await result(first);
    await untilWorking(working, [second]);
    await result(second);
    await env.client.workflow.getHandle(roomScheduleWorkflowId(first.roomId)).result();

    await launcher.launch(first);
    await env.client.workflow.getHandle(roomScheduleWorkflowId(first.roomId)).result();
  });

  expect(working).toEqual([first.runId, second.runId]);
});

// fails if: a run carried as active across continue-as-new, then terminated, keeps its agent busy for good (the
// review's first round): the schedule no longer hears its end, and the run cannot tell it
it("after the schedule continues as new, a run terminated frees its agent once the schedule checks", async () => {
  const request = roomOf();
  const [first, second] = [request(1), request(1)];
  const { activities, working, finish, releaseAll } = heldRuns({ roomScheduleCheckMs: 200 });
  for (const run of [first, second]) await continuingLauncher.launch(run);
  const schedule = continuing.client.workflow.getHandle(roomScheduleWorkflowId(first.roomId));
  const opened = await schedule.describe();
  const worker = await workerWith(activities, continuing);

  await whileHeld(worker, releaseAll, async () => {
    await untilWorking(working, [first]);
    // The execution that started the first run is gone: the first is no child of the current one.
    await expect.poll(async () => (await schedule.describe()).runId, { timeout: 30_000 }).not.toBe(opened.runId);
    await continuing.client.workflow.getHandle(runWorkflowId(first.runId)).terminate();
    // Its model turn, still held, ends too: the worker stops only once its activities end.
    finish(first.runId);

    await untilWorking(working, [second]);
    finish(second.runId);
    await result(second, continuing);
  });
});

// fails if: a schedule that continued as new with a run working and nothing waiting waits with no timer, so a request
// to the same agent that arrives later stays queued for good once that run is terminated (the review's second round)
it("after the schedule continues as new alone, a request that arrives later starts once the terminated run is checked", async () => {
  const request = roomOf();
  const [first, second] = [request(1), request(1)];
  const { activities, working, finish, releaseAll } = heldRuns({ roomScheduleCheckMs: 200 });
  await continuingLauncher.launch(first);
  const schedule = continuing.client.workflow.getHandle(roomScheduleWorkflowId(first.roomId));
  const opened = await schedule.describe();
  const worker = await workerWith(activities, continuing);

  await whileHeld(worker, releaseAll, async () => {
    await untilWorking(working, [first]);
    // The execution that started the first run is gone, and the next one, its first task done, waits with nothing
    // queued: the second arrives during that wait, not with the task.
    await expect
      .poll(
        async () => {
          if ((await schedule.describe()).runId === opened.runId) return false;
          const events = (await schedule.fetchHistory()).events ?? [];
          return events.some((event) => event.workflowTaskCompletedEventAttributes);
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    await continuingLauncher.launch(second);
    // ADR-0034: the schedule answers the sweep with the runs it holds: the second is queued behind the first.
    await expect.poll(() => continuingLauncher.isLaunched(second), { timeout: 30_000 }).toBe(true);
    expect(await started(second, continuing)).toBe(false);
    await continuing.client.workflow.getHandle(runWorkflowId(first.runId)).terminate();
    // Its model turn, still held, ends too: the worker stops only once its activities end.
    finish(first.runId);

    await untilWorking(working, [second]);
    finish(second.runId);
    await result(second, continuing);
  });
});

// fails if: each request that wakes the schedule starts its check's wait over, so another agent asked more often than
// the interval puts the check off for good, and the agent of a run carried across continue-as-new and terminated stays
// busy (the review's third round)
it("with another agent asked every 2 s, a run carried across continue-as-new and terminated is checked within the interval", async () => {
  const request = roomOf();
  const [first, second] = [request(1), request(1)];
  const { activities, working, finish, releaseAll } = heldRuns({ roomScheduleCheckMs: 4_000 });
  const workingAt = new Map<string, number>();
  const worker = await workerWith(
    {
      ...activities,
      markRunWorking: async (run) => {
        workingAt.set(run.runId, Date.now());
        await activities.markRunWorking(run);
      },
    },
    continuing,
  );
  await continuingLauncher.launch(first);
  const schedule = continuing.client.workflow.getHandle(roomScheduleWorkflowId(first.roomId));
  const opened = await schedule.describe();
  // Another agent's runs end at once: each request finds that agent free and wakes the schedule to start it.
  const askOther = async () => {
    const other = request(2);
    finish(other.runId);
    await continuingLauncher.launch(other);
  };
  let terminatedAt = 0;

  await whileHeld(worker, releaseAll, async () => {
    await untilWorking(working, [first]);
    // The execution that started the first run is gone: the first is no child of the current one.
    await expect.poll(async () => (await schedule.describe()).runId, { timeout: 30_000 }).not.toBe(opened.runId);
    await continuingLauncher.launch(second);
    await expect.poll(() => continuingLauncher.isLaunched(second), { timeout: 30_000 }).toBe(true);

    await askOther();
    terminatedAt = Date.now();
    await continuing.client.workflow.getHandle(runWorkflowId(first.runId)).terminate();
    // Its model turn, still held, ends too: the worker stops only once its activities end.
    finish(first.runId);
    // The other agent asked every 2 s, for three intervals or until the second works.
    for (let asked = 1; asked < 6 && !workingAt.has(second.runId); asked += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await askOther();
    }
    finish(second.runId);
    if (workingAt.has(second.runId)) await result(second, continuing);
  });

  // One interval, and the time to start the run.
  expect((workingAt.get(second.runId) ?? Number.POSITIVE_INFINITY) - terminatedAt).toBeLessThan(6_000);
});
