import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { personIn } from "../../testing/people.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { addRoomMember, listRoomEvents, postMessage, removeRoomMember } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { endRunWithoutReply } from "./end-run-without-reply.ts";
import { queueRuns } from "./queue-runs.ts";

// #18, item 4: each change of a run's state enters the Room's log as run.state_changed, by the Room's only writer,
// in the same transaction as the run's row.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/** The messages and run states of the Room's log, in its order, as `reader` sees them; agent.added is left out. */
async function runStates(deps: TestDeps, reader: AuthContext, roomId: string): Promise<Record<string, unknown>[]> {
  const log = await listRoomEvents(deps, reader, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events
    .flatMap((event) => (event.type === "agent.added" ? [] : [event]))
    .map((event) =>
      event.type === "run.state_changed"
        ? { seq: event.seq, author: event.author.type, ...event.payload }
        : { seq: event.seq, type: event.type },
    );
}

// fails if: queueing a run does not write the queued state into the Room's log with the run's ids
it("a queued run enters the Room's log as run.state_changed queued, after the message that asked for it", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);

  const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });

  expect(queued).toMatchObject({ agentId, created: true });
  expect(await runStates(deps, owner, roomId)).toEqual([
    { seq: 2, type: "message.posted" },
    { seq: 3, author: "system", runId: queued?.runId, agentId, status: "queued", triggerSeq: 2 },
  ]);
});

// fails if: the same message and agent queued twice, one after the other or at the same time, makes two runs
it("queueing the same message for the same agent again, also at the same time, keeps one run", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const request = { roomId, triggerSeq: requestSeq, agentIds: [agentId] };

  const [first] = await queueRuns(deps, owner, request);
  const again = await Promise.all(Array.from({ length: 5 }, () => queueRuns(deps, owner, request)));

  expect(new Set(again.flat().map((run) => run.runId))).toEqual(new Set([first?.runId]));
  expect(again.flat().every((run) => !run.created)).toBe(true);
  expect(await runStates(deps, owner, roomId)).toEqual([
    { seq: 2, type: "message.posted" },
    { seq: 3, author: "system", runId: first?.runId, agentId, status: "queued", triggerSeq: 2 },
  ]);
});

// fails if: the states enter the log out of order, or a repeated change (a retried activity) writes a second event
it("a run goes queued, working, done, each state once in the log even when a change is repeated", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const runId = queued?.runId ?? "";

  const changes = [
    await changeRunState(deps, owner, { runId, status: "working" }),
    await changeRunState(deps, owner, { runId, status: "working" }),
    await changeRunState(deps, owner, { runId, status: "done", outcome: "held" }),
    await changeRunState(deps, owner, { runId, status: "done", outcome: "held" }),
  ];

  expect(changes.map((change) => change.ok)).toEqual([true, true, true, true]);
  const states = await runStates(deps, owner, roomId);
  expect(states.map((state) => state.status ?? state.type)).toEqual(["message.posted", "queued", "working", "done"]);
});

// fails if: a run skips a state (done before working)
it("a queued run cannot be done before it worked", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });

  const done = await changeRunState(deps, owner, { runId: queued?.runId ?? "", status: "done", outcome: "held" });

  expect(done).toEqual({ ok: false, error: { code: "run_not_in_state" } });
  expect(await runStates(deps, owner, roomId)).toHaveLength(2);
});

// fails if: a run of one workspace can be moved by someone acting in another
it("a run of another workspace is not found", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const globex = await roomWithAgent(deps, linus);

  const moved = await changeRunState(deps, globex.owner, { runId: queued?.runId ?? "", status: "working" });

  expect(moved).toEqual({ ok: false, error: { code: "run_not_found" } });
  expect(await runStates(deps, owner, roomId)).toHaveLength(2);
});

// fails if: a person who is no longer an active member of the Room still gets an agent to work there
it("a person removed from the Room before the run is written gets no run", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const member = await personIn(deps, owner.workspaceId, bea, "member");
  const added = await addRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: member.auth.userId });
  if (!added.ok) throw new Error(added.error.code);
  const message = await postMessage(deps, member.auth, { roomId, eventId: randomUUID(), text: "@Atlas sum it up" });
  if (!message.ok) throw new Error(message.error.code);
  const removed = await removeRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: member.auth.userId });
  if (!removed.ok) throw new Error(removed.error.code);

  const queued = await queueRuns(deps, member.auth, {
    roomId,
    triggerSeq: message.value.event.seq,
    agentIds: [agentId],
  });

  expect(queued).toEqual([]);
  expect((await runStates(deps, owner, roomId)).filter((event) => event.status !== undefined)).toEqual([]);
});

// fails if: a run that stops at a limit or fails does not say why and who asked for it, writes its state twice when
// the change is repeated, or can still be done afterwards (#20)
it.each([
  { outcome: "step_limit", status: "limit_reached" },
  { outcome: "active_time_limit", status: "limit_reached" },
  { outcome: "cost_limit", status: "limit_reached" },
  { outcome: "model_unavailable", status: "failed" },
  { outcome: "model_refused", status: "failed" },
  { outcome: "timeout", status: "failed" },
  { outcome: "unexpected_error", status: "failed" },
] as const)(
  "a run that ends with $outcome ends $status once, with the reason and who asked",
  async ({ outcome, status }) => {
    const deps = makeTestDeps();
    const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
    const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
    const runId = queued?.runId ?? "";
    await changeRunState(deps, owner, { runId, status: "working" });

    const ended = await endRunWithoutReply(deps, owner, { runId, outcome });
    const again = await endRunWithoutReply(deps, owner, { runId, outcome });
    const done = await changeRunState(deps, owner, { runId, status: "done", outcome: "held" });

    expect(ended).toEqual({ ok: true, value: { outcome, resent: false } });
    expect(again).toEqual({ ok: true, value: { outcome, resent: true } });
    expect(done).toEqual({ ok: false, error: { code: "run_not_in_state" } });
    const states = await runStates(deps, owner, roomId);
    expect(states.slice(2)).toEqual([
      { seq: 4, author: "system", runId, agentId, status: "working", triggerSeq: 2 },
      { seq: 5, author: "system", runId, agentId, status, triggerSeq: 2, reason: outcome, requestedBy: owner.userId },
    ]);
  },
);
