import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { personIn } from "../../testing/people.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { testWorker } from "../../testing/worker.ts";
import { entryAccess } from "../library/index.ts";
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
  const added = await addRoomMember(
    deps,
    owner,
    { roomId, eventId: randomUUID(), userId: member.auth.userId },
    entryAccess,
  );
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

// fails if: a run that stops at a limit or fails does not say who asked for it, a failed one says why in the Room or
// one stopped at a limit does not say which (#233: the Room has a sentence for each limit, and none for a failure),
// writes its state twice when the change is repeated, or can still be done afterwards (#20)
it.each([
  { outcome: "step_limit", status: "limit_reached", said: { reason: "step_limit" } },
  { outcome: "active_time_limit", status: "limit_reached", said: { reason: "active_time_limit" } },
  { outcome: "cost_limit", status: "limit_reached", said: { reason: "cost_limit" } },
  { outcome: "model_unavailable", status: "failed", said: {} },
  { outcome: "model_refused", status: "failed", said: {} },
  { outcome: "timeout", status: "failed", said: {} },
  { outcome: "unexpected_error", status: "failed", said: {} },
] as const)(
  "a run that ends with $outcome ends $status once, with who asked, and in the Room only the limit it stopped at",
  async ({ outcome, status, said }) => {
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
      // #233: why it failed stays in the run's record, never in the Room.
      { seq: 5, author: "system", runId, agentId, status, triggerSeq: 2, requestedBy: owner.userId, ...said },
    ]);
  },
);

// fails if: a run that failed because Agora could not authenticate with the model's provider does not say so to the
// Room, so its line blames the model (#1157), or the Room gets the runtime's code instead of the one fixed cause
it.each(["oauth_auth", "credential_read", "not_configured"] as const)(
  "a run whose model could not be reached for %s says to the Room only that Agora could not authenticate",
  async (modelFailureReason) => {
    const deps = makeTestDeps();
    const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
    const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
    const runId = queued?.runId ?? "";
    await changeRunState(deps, owner, { runId, status: "working" });

    await endRunWithoutReply(deps, owner, { runId, outcome: "model_refused", modelFailureReason });

    expect((await runStates(deps, owner, roomId)).at(-1)).toEqual({
      seq: 5,
      author: "system",
      runId,
      agentId,
      status: "failed",
      triggerSeq: 2,
      requestedBy: owner.userId,
      cause: "provider_auth",
    });
  },
);

// fails if: the reason a run failed or stopped, which the events written before #233 still hold, reaches whoever
// reads the Room's log (founder's decision of 2026-10-17: it stays in the run's record, logs and spans)
it("a failed state written before #233, with its reason, is read without it", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const runId = randomUUID();
  // The shape the log held before #233, written directly: appendEvent no longer writes the reason.
  await testWorker().db.$client.query(
    `with next as (update room set last_seq = last_seq + 1 where id = $1 returning workspace_id, last_seq)
     insert into room_event (id, workspace_id, room_id, seq, event_id, type, author_type, author_id, payload, created_at)
     select gen_random_uuid(), workspace_id, $1, last_seq, gen_random_uuid(), 'run.state_changed', 'system', null,
       jsonb_build_object('runId', $2::text, 'agentId', $3::text, 'triggerSeq', $4::int, 'status', 'failed',
         'reason', 'model_unavailable', 'requestedBy', $5::text), now()
     from next`,
    [roomId, runId, agentId, requestSeq, owner.userId],
  );

  const states = await runStates(deps, owner, roomId);

  expect(states.at(-1)).toEqual({
    seq: requestSeq + 1,
    author: "system",
    runId,
    agentId,
    triggerSeq: requestSeq,
    status: "failed",
    requestedBy: owner.userId,
  });
});

// fails if: the reason a run failed is written into the Room's log, even if no reader shows it (#233: it goes to the
// run's record, logs and spans), or a run stopped at a limit stores more than which limit. Read straight from the
// table: no reader of the domain returns it.
it.each([
  {
    outcome: "cost_limit",
    status: "limit_reached",
    ended: ["agentId", "reason", "requestedBy", "runId", "status", "triggerSeq"],
  },
  {
    outcome: "model_unavailable",
    status: "failed",
    ended: ["agentId", "requestedBy", "runId", "status", "triggerSeq"],
  },
] as const)("a run that ends $status stores no reason of failure in the Room's log", async ({ outcome, ended }) => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const runId = queued?.runId ?? "";
  await changeRunState(deps, owner, { runId, status: "working" });

  await endRunWithoutReply(deps, owner, { runId, outcome });

  const { rows } = await testWorker().db.$client.query(
    "select payload from room_event where room_id = $1 and type = 'run.state_changed' order by seq",
    [roomId],
  );
  expect(rows.map((row) => Object.keys(row.payload).sort())).toEqual([
    ["agentId", "runId", "status", "triggerSeq"],
    ["agentId", "runId", "status", "triggerSeq"],
    ended,
  ]);
});
