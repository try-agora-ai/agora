import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { type AgentRuntime, AgentRuntimeError, type AgentUsage } from "../../ports/agent-runtime.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingRoom, startAndWait } from "../../testing/locks.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import {
  endAgentStep,
  followRoom,
  postMessage,
  readRoomLiveState,
  renewAgentWriting,
  startAgentStep,
} from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import type { RunLimits } from "./run-budget.ts";

// #522: while its run works, the agent's line says what the run is doing: waiting for the model, writing, having its
// reply checked, writing it again. Only the kind of step and since when, by the server's clock; never the reply. The
// model is a runtime scripted here: what the provider's timing says, in order, and where it waits for the test.

type TestDeps = ReturnType<typeof makeTestDeps>;
type Author = { type: "user" | "agent"; id: string; step?: { kind: string; startedAtMs: number } };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const LIMITS: RunLimits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 };
const NO_USAGE: AgentUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 0,
  costUsd: 0,
};
const T0 = Date.parse("2026-01-01T00:00:00.000Z");

/** What the model does, in order: a timing event, a sign of life, a failure, a wait for the test, or a change of time. */
type Beat = "request" | "token" | "end" | "progress" | "fail" | Promise<void> | (() => void);

/** A model that does `beats` in order, then answers `text`. */
const scripted = (beats: Beat[], text = "The plan."): AgentRuntime => ({
  async reply(input) {
    for (const beat of beats) {
      if (beat === "progress") input.onProgress();
      else if (beat === "fail") throw new AgentRuntimeError("the provider failed", { retryable: false, status: 500 });
      // The steps' own promise, when the observer gives one: the test reads the line once they are written.
      else if (typeof beat === "string") await input.onModelTiming?.(beat);
      else if (typeof beat === "function") beat();
      else await beat;
    }
    input.afterModelCall(NO_USAGE);
    return { kind: "finished", text, usage: NO_USAGE };
  },
  readsImages: () => false,
  contextWindow: () => undefined,
});

function movableClock(iso: string) {
  let now = new Date(iso).getTime();
  return {
    now: () => new Date(now),
    advance(ms: number) {
      now += ms;
    },
  };
}

/** Follows the Room as `reader`, and waits until it is told `list` of who writes. */
async function watchWriting(deps: TestDeps, reader: AuthContext, roomId: string) {
  const follow = await followRoom(deps, reader, { roomId });
  if (!follow.ok) throw new Error(follow.error.code);
  const lists: Author[][] = [];
  const waiters: Array<{ expected: string; resolve: () => void }> = [];
  follow.value.start({
    deliver: async () => undefined,
    end: async () => undefined,
    fail(_roomId, error) {
      throw error;
    },
    async typing(_roomId, authors) {
      lists.push(authors);
      for (const waiter of waiters) if (JSON.stringify(authors) === waiter.expected) waiter.resolve();
    },
  });
  return {
    lists,
    stop: () => follow.value.stop(),
    async until(list: Author[]) {
      if (JSON.stringify(lists.at(-1) ?? []) === JSON.stringify(list)) return;
      const reached = Promise.withResolvers<void>();
      waiters.push({ expected: JSON.stringify(list), resolve: reached.resolve });
      const timer = setTimeout(
        () => reached.reject(new Error(`never given ${JSON.stringify(list)}: ${JSON.stringify(lists)}`)),
        3_000,
      );
      try {
        await reached.promise;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/** Ada's run of Atlas, working: its line says it writes. */
async function workingRun(deps: TestDeps) {
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const posted = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "@Atlas plan it" });
  if (!posted.ok) throw new Error(posted.error.code);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: posted.value.event.seq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  const begun = await beginGeneration(deps, owner, { runId: run.runId });
  if (!begun.ok) throw new Error(begun.error.code);
  return { owner, roomId, agentId, runId: run.runId };
}

function generate(
  deps: TestDeps,
  agentRuntime: AgentRuntime,
  owner: AuthContext,
  runId: string,
  progressed = () => undefined,
) {
  return generateRunReply({ ...deps, agentRuntime }, owner, {
    runId,
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: LIMITS,
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: progressed,
  });
}

const agentWith = (agentId: string, kind?: string, startedAtMs = T0): Author[] => [
  kind === undefined ? { type: "agent", id: agentId } : { type: "agent", id: agentId, step: { kind, startedAtMs } },
];

const stepsSeen = (lists: Author[][]) => lists.flat().flatMap((author) => (author.step ? [author.step] : []));

// fails if: the line does not say the agent waits for the model until its first token, then that it writes from that
// token, each from when it started; a later token starts the writing over; the run's own progress is not told; or a
// step stays once the reply is written
it("the step changes to writing when the first token comes", async () => {
  const clock = movableClock("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { owner, roomId, agentId, runId } = await workingRun(deps);
  const view = await watchWriting(deps, owner, roomId);
  const firstToken = Promise.withResolvers<void>();
  const end = Promise.withResolvers<void>();
  let progressed = 0;
  const secondToken = Promise.withResolvers<void>();
  const written = Promise.withResolvers<void>();
  const model = scripted([
    "request",
    firstToken.promise,
    "progress",
    "token",
    secondToken.promise,
    "token",
    () => written.resolve(),
    end.promise,
    "end",
  ]);

  const generating = generate(deps, model, owner, runId, () => {
    progressed++;
  });
  await view.until(agentWith(agentId, "waiting_for_model"));
  clock.advance(3_000);
  firstToken.resolve();
  await view.until(agentWith(agentId, "writing", T0 + 3_000));
  clock.advance(5_000);
  secondToken.resolve();
  await written.promise;
  // A later token neither starts the writing over nor ends it.
  expect((await readRoomLiveState(deps, roomId)).typing).toEqual(agentWith(agentId, "writing", T0 + 3_000));
  end.resolve();
  const generated = await generating;
  await view.until(agentWith(agentId));
  await view.stop();

  expect(generated.ok && generated.value.kind === "finished" && generated.value.text).toBe("The plan.");
  expect(stepsSeen(view.lists)).toEqual([
    { kind: "waiting_for_model", startedAtMs: T0 },
    { kind: "writing", startedAtMs: T0 + 3_000 },
  ]);
  expect(progressed).toBe(1);
});

// fails if: a call that ends without a token keeps its step, or turns it into writing, while the run goes on
it("a call that ends without writing leaves no step while the run goes on", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, runId } = await workingRun(deps);
  const view = await watchWriting(deps, owner, roomId);
  const ended = Promise.withResolvers<void>();
  const after = Promise.withResolvers<void>();

  const generating = generate(deps, scripted(["request", ended.promise, "end", after.promise]), owner, runId);
  await view.until(agentWith(agentId, "waiting_for_model"));
  ended.resolve();
  await view.until(agentWith(agentId));
  after.resolve();
  await generating;
  await view.stop();

  expect(stepsSeen(view.lists).map((step) => step.kind)).toEqual(["waiting_for_model"]);
});

// fails if: a token that comes outside any call, as a provider may send, breaks the generation or shows a step
it("a token outside any call shows nothing and breaks nothing", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, runId } = await workingRun(deps);

  const generated = await generate(deps, scripted(["token"]), owner, runId);

  expect(generated.ok && generated.value.kind).toBe("finished");
  expect((await readRoomLiveState(deps, roomId)).typing).toEqual(agentWith(agentId));
});

// fails if: a generation that fails in the middle of a call leaves its step on the line
it("a generation that fails in the middle of a call takes its step off", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, runId } = await workingRun(deps);
  const view = await watchWriting(deps, owner, roomId);
  const failing = Promise.withResolvers<void>();

  const generating = generate(deps, scripted(["request", failing.promise, "fail"]), owner, runId);
  await view.until(agentWith(agentId, "waiting_for_model"));
  failing.resolve();
  await generating.catch(() => undefined);
  await view.until(agentWith(agentId));
  await view.stop();
});

// fails if: a step that goes on is renewed on every sign of life instead of once 20 s passed since its start or its
// last renewal, or a step is renewed once the call ended: signs of life at 10, 20, 30 and 45 s renew it at 20 and 45
it("a step that goes on renews its entry 20 s after its start or its last renewal, and none after the call", async () => {
  const clock = movableClock("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { owner, runId } = await workingRun(deps);
  let renewals = 0;
  const redis = {
    ...deps.redis,
    renewInExpiringSet: (...renewal: Parameters<typeof deps.redis.renewInExpiringSet>) => {
      if (renewal[0].startsWith("agent-step:")) renewals++;
      return deps.redis.renewInExpiringSet(...renewal);
    },
  };
  const at = (ms: number) => () => clock.advance(ms);
  const model = scripted([
    "request",
    at(10_000),
    "progress",
    at(10_000),
    "progress",
    at(10_000),
    "progress",
    at(15_000),
    "progress",
    "end",
    at(30_000),
    "progress",
  ]);

  const generated = await generate({ ...deps, redis }, model, owner, runId);

  expect(generated.ok).toBe(true);
  expect(renewals).toBe(2);
});

// fails if: a step found expired when it renews is not logged, by ids and kind only (#522, observability)
it("a step found expired when it renews is logged and shown again", async () => {
  const clock = movableClock("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { owner, roomId, agentId, runId } = await workingRun(deps);
  const late = Promise.withResolvers<void>();
  const view = await watchWriting(deps, owner, roomId);

  const generating = generate(deps, scripted(["request", late.promise, "progress", "end"]), owner, runId);
  await view.until(agentWith(agentId, "waiting_for_model"));
  // The run's writing renews on its own; the step, a minute and more without a sign of life from the model.
  clock.advance(61_000);
  await renewAgentWriting(deps, { roomId, agentId, runId });
  late.resolve();
  await generating;
  await view.stop();

  expect(deps.logger.lines.filter((line) => line.msg === "agent step expired before it ended")).toEqual([
    expect.objectContaining({
      level: "warn",
      roomId: `room_${roomId}`,
      agentId: `agent_${agentId}`,
      runId: `run_${runId}`,
      step: "waiting_for_model",
    }),
  ]);
});

// fails if: the line does not say the reply is being checked while the gate decides, or keeps saying so after
it("the line says the reply is being checked while the gate decides, and goes once it is posted", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, runId } = await workingRun(deps);
  const view = await watchWriting(deps, owner, roomId);

  // The Room held: the post waits for its lock with the check begun, where the line is read.
  const posting = await holdingRoom(roomId, async () => {
    const pending = await startAndWait(1, () => postRunReply(deps, owner, { runId, text: "The plan." }));
    await view.until(agentWith(agentId, "checking_reply"));
    return pending;
  });
  const posted = await posting.pending;
  await view.until([]);
  await view.stop();

  expect(posted.ok && posted.value.outcome).toBe("posted");
});

// fails if: a post that fails leaves its check on the line, over the attempt that comes next (#522 review)
it("a post that fails takes its check off the line", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, runId } = await workingRun(deps);
  // The database refuses the post's transaction, as one down at that moment; everything read before works.
  const db = new Proxy(deps.db, {
    get(target, property) {
      if (property === "transaction") return () => Promise.reject(new Error("the database is down"));
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

  await expect(postRunReply({ ...deps, db }, owner, { runId, text: "The plan." })).rejects.toThrow(
    "the database is down",
  );

  expect((await readRoomLiveState(deps, roomId)).typing).toEqual(agentWith(agentId));
});

// fails if: a generation after the gate refused the reply does not say the agent writes again, from its first call,
// or turns that into a first writing at its first token
it("a generation after the gate refused the reply says the agent writes it again", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, runId } = await workingRun(deps);
  const redone = await beginGeneration(deps, owner, { runId, redo: { count: 1, reason: "permissions_changed" } });
  if (!redone.ok) throw new Error(redone.error.code);
  const view = await watchWriting(deps, owner, roomId);
  const firstToken = Promise.withResolvers<void>();

  const generating = generate(deps, scripted(["request", firstToken.promise, "token", "end"]), owner, runId);
  await view.until(agentWith(agentId, "writing_again"));
  firstToken.resolve();
  await generating;
  await view.until(agentWith(agentId));
  await view.stop();

  expect(stepsSeen(view.lists).map((step) => step.kind)).toEqual(["writing_again"]);
});

// fails if: the steps of the tools stop showing as they did: the search by its kind, the wait with the agent waited for
it("the search and the wait for another run still show as before", async () => {
  const deps = makeTestDeps();
  const { roomId, agentId, runId } = await workingRun(deps);
  const run = { roomId, agentId, runId };
  const searching = { ...run, step: "searching_library" as const, startedAtMs: T0 };
  const waiting = { ...run, step: "waiting_for_run" as const, startedAtMs: T0, agentWaitedFor: agentId };

  await startAgentStep(deps, searching);
  const searched = (await readRoomLiveState(deps, roomId)).typing;
  await endAgentStep(deps, searching);
  await startAgentStep(deps, waiting);
  const waited = (await readRoomLiveState(deps, roomId)).typing;

  expect([searched, waited]).toEqual([
    agentWith(agentId, "searching_library"),
    [{ type: "agent", id: agentId, step: { kind: "waiting_for_run", agentId, startedAtMs: T0 } }],
  ]);
});

// fails if: a person of another workspace follows the Room, and so is told the steps of its runs
it("a person of another workspace cannot follow the Room, so never sees its steps", async () => {
  const deps = makeTestDeps();
  const { roomId } = await workingRun(deps);
  const { owner: outsider } = await roomWithAgent(deps, {
    subject: "google-bob",
    email: "bob@globex.test",
    name: "Bob",
  });

  expect(await followRoom(deps, outsider, { roomId })).toEqual({ ok: false, error: { code: "room_not_found" } });
});
