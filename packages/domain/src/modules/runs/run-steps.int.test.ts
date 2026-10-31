import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { FakeAgentRuntime } from "../../testing/fakes/agent-runtime.ts";
import { holdingRoom, startAndWait } from "../../testing/locks.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { followRoom, postMessage, renewAgentWriting } from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { generateRunReply } from "./generate-run-reply.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import type { RunLimits } from "./run-budget.ts";

// #522: while its run works, the agent's line says what the run is doing: waiting for the model, writing, having its
// reply checked, writing it again. Only the kind of step and since when, by the server's clock; never the reply.

type TestDeps = ReturnType<typeof makeTestDeps>;
type Author = { type: "user" | "agent"; id: string; step?: { kind: string; startedAtMs: number } };

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const LIMITS: RunLimits = { maxSteps: 64, maxActiveMs: 1_800_000, maxCostMicroUsd: 5_000_000 };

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

const generate = (deps: TestDeps, agentRuntime: FakeAgentRuntime, owner: AuthContext, runId: string) =>
  generateRunReply({ ...deps, agentRuntime }, owner, {
    runId,
    contextTokens: 1000,
    runWait: { pollMs: 2_000, maxMs: 600_000 },
    searchTopK: { fallback: 8, byModel: {} },
    signal: new AbortController().signal,
    limits: LIMITS,
    spent: { steps: 0, activeMs: 0, costMicroUsd: 0 },
    onSpent: () => undefined,
    unknownUsageCalls: 0,
    onProgress: () => undefined,
  });

// fails if: the line does not say the agent waits for the model until its first token, then that it writes from that
// token, each from when it started, or keeps a step once the reply is written
it("the step changes to writing when the first token comes", async () => {
  const clock = movableClock("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { owner, roomId, agentId, runId } = await workingRun(deps);
  const view = await watchWriting(deps, owner, roomId);
  const firstToken = Promise.withResolvers<void>();
  const end = Promise.withResolvers<void>();
  const agentRuntime = new FakeAgentRuntime().willThinkThenWrite(firstToken.promise, end.promise, "The plan.");

  const generating = generate(deps, agentRuntime, owner, runId);
  await view.until([{ type: "agent", id: agentId, step: { kind: "waiting_for_model", startedAtMs: 1767225600000 } }]);
  clock.advance(3_000);
  firstToken.resolve();
  await view.until([{ type: "agent", id: agentId, step: { kind: "writing", startedAtMs: 1767225603000 } }]);
  clock.advance(5_000);
  end.resolve();
  const generated = await generating;
  await view.until([{ type: "agent", id: agentId }]);
  await view.stop();

  expect(generated.ok && generated.value.kind).toBe("finished");
});

// fails if: the line does not say the reply is being checked while the gate decides on it, or keeps saying so after
it("the line says the reply is being checked while the gate decides, and goes once it is posted", async () => {
  const clock = movableClock("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { owner, roomId, agentId, runId } = await workingRun(deps);
  const view = await watchWriting(deps, owner, roomId);

  // The Room held: the post waits for its lock with the check begun, where the line is read.
  const posting = await holdingRoom(roomId, async () => {
    const pending = await startAndWait(1, () => postRunReply(deps, owner, { runId, text: "The plan." }));
    await view.until([{ type: "agent", id: agentId, step: { kind: "checking_reply", startedAtMs: 1767225600000 } }]);
    return pending;
  });
  const posted = await posting.pending;
  await view.until([]);
  await view.stop();

  expect(posted.ok && posted.value.outcome).toBe("posted");
});

// fails if: a generation after the gate refused the reply does not say the agent writes again, from its first call
it("a generation after the gate refused the reply says the agent writes it again", async () => {
  const clock = movableClock("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { owner, roomId, agentId, runId } = await workingRun(deps);
  const redone = await beginGeneration(deps, owner, { runId, redo: { count: 1, reason: "permissions_changed" } });
  if (!redone.ok) throw new Error(redone.error.code);
  const view = await watchWriting(deps, owner, roomId);
  const firstToken = Promise.withResolvers<void>();
  const end = Promise.withResolvers<void>();
  const agentRuntime = new FakeAgentRuntime().willThinkThenWrite(firstToken.promise, end.promise, "The plan.");

  const generating = generate(deps, agentRuntime, owner, runId);
  await view.until([{ type: "agent", id: agentId, step: { kind: "writing_again", startedAtMs: 1767225600000 } }]);
  clock.advance(2_000);
  firstToken.resolve();
  clock.advance(2_000);
  end.resolve();
  await generating;
  await view.until([{ type: "agent", id: agentId }]);
  await view.stop();

  // Its first token does not turn it into a first writing.
  expect(view.lists.flat().flatMap((author) => (author.step ? [author.step.kind] : []))).toEqual(["writing_again"]);
});

// fails if: a step that went on past its entry's minute without a renewal is not logged when it renews, by ids and
// kind only, or is not shown again (#522, observability)
it("a step found expired when it renews is logged and shown again", async () => {
  const clock = movableClock("2026-01-01T00:00:00.000Z");
  const deps = makeTestDeps({ clock });
  const { owner, roomId, agentId, runId } = await workingRun(deps);
  const firstToken = Promise.withResolvers<void>();
  const end = Promise.withResolvers<void>();
  const agentRuntime = new FakeAgentRuntime().willThinkThenWrite(firstToken.promise, end.promise, "The plan.");
  const view = await watchWriting(deps, owner, roomId);

  const generating = generate(deps, agentRuntime, owner, runId);
  await view.until([{ type: "agent", id: agentId, step: { kind: "waiting_for_model", startedAtMs: 1767225600000 } }]);
  // The run's writing renews on its own; the step, a minute and more without a sign of life from the model.
  clock.advance(61_000);
  await renewAgentWriting(deps, { roomId, agentId, runId });
  firstToken.resolve();
  end.resolve();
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
