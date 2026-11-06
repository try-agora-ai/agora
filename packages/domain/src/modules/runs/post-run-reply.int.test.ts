import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { personIn } from "../../testing/people.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { archiveAgent } from "../agents/index.ts";
import { entryAccess } from "../library/index.ts";
import {
  addRoomMember,
  followRoom,
  listRoomEvents,
  postMessage,
  removeRoomAgent,
  removeRoomMember,
} from "../rooms/index.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { endRunWithoutReply } from "./end-run-without-reply.ts";
import { listGateDecisions } from "./list-gate-decisions.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";

// #19, items 3 to 5: the reply held in the run enters the Room once, as a message of the agent, and only then is the
// run done.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const linus = { subject: "google-linus", email: "linus@globex.test", name: "Linus" };

/** The Room's log after agent.added, as `reader` sees it: each event by what it is. */
async function logOf(deps: TestDeps, reader: AuthContext, roomId: string): Promise<Record<string, unknown>[]> {
  const log = await listRoomEvents(deps, reader, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event): Record<string, unknown>[] => {
    if (event.type === "message.posted") return [{ seq: event.seq, author: event.author, ...event.payload }];
    if (event.type === "run.state_changed") return [{ seq: event.seq, status: event.payload.status }];
    return [];
  });
}

/** A run of Atlas asked by `requester`'s message, moved to working: the model's turn is over. */
async function workingRun(deps: TestDeps, requester: AuthContext, roomId: string, agentId: string, seq: number) {
  const [queued] = await queueRuns(deps, requester, { roomId, triggerSeq: seq, agentIds: [agentId] });
  if (!queued) throw new Error("no run was queued");
  const working = await changeRunState(deps, requester, { runId: queued.runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  return queued.runId;
}

/** Ada's Room with Atlas, her request at seq 2 and its run working. */
async function adaAsked(deps: TestDeps) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const runId = await workingRun(deps, owner, roomId, agentId, requestSeq);
  return { owner, roomId, agentId, runId };
}

// fails if: a post repeated for the same run (a retried activity, a worker that died after the commit) writes a
// second message (the first test of #19)
it("the post of a run's reply run twice for the same run writes a single message.posted", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, runId } = await adaAsked(deps);

  const first = await postRunReply(deps, owner, { runId, text: "Friday." });
  const second = await postRunReply(deps, owner, { runId, text: "Friday." });

  expect(first).toEqual({ ok: true, value: { outcome: "posted", resent: false } });
  expect(second).toEqual({ ok: true, value: { outcome: "posted", resent: true } });
  expect(await logOf(deps, owner, roomId)).toEqual([
    { seq: 2, author: { type: "user", id: owner.userId }, text: "@Atlas sum it up", ...mentionPayload(agentId) },
    { seq: 3, status: "queued" },
    { seq: 4, status: "working" },
    { seq: 5, author: { type: "agent", id: agentId }, text: "Friday.", replyToSeq: 2, agentVersion: 1 },
    { seq: 6, status: "done" },
  ]);
});

/** The mentions of "@Atlas sum it up". */
const mentionPayload = (agentId: string) => ({
  mentions: [{ type: "agent", id: agentId }],
  mentionSpans: [{ type: "agent", id: agentId, start: 0, end: 6 }],
});

// fails if: posts of the same run at the same time race past the idempotency and write two messages
it("five posts of the same run at the same time write one message and one done", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await adaAsked(deps);

  const posts = await Promise.all(Array.from({ length: 5 }, () => postRunReply(deps, owner, { runId, text: "once" })));

  expect(posts.filter((post) => post.ok && !post.value.resent)).toHaveLength(1);
  expect(posts.every((post) => post.ok && post.value.outcome === "posted")).toBe(true);
  const log = await logOf(deps, owner, roomId);
  expect(log.filter((event) => event.text === "once")).toHaveLength(1);
  expect(log.filter((event) => event.status === "done")).toHaveLength(1);
});

// fails if: the reply enters right after the request instead of at the end, after what people wrote meanwhile
it("a message written while the agent worked stays before the reply, which still points at the request", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await adaAsked(deps);
  const meanwhile = await postMessage(deps, owner, { roomId, eventId: randomUUID(), text: "meanwhile" });
  if (!meanwhile.ok) throw new Error(meanwhile.error.code);

  await postRunReply(deps, owner, { runId, text: "late answer" });

  const log = await logOf(deps, owner, roomId);
  expect(log.slice(3).map(({ seq, text, replyToSeq, status }) => ({ seq, text, replyToSeq, status }))).toEqual([
    { seq: 5, text: "meanwhile", replyToSeq: undefined, status: undefined },
    { seq: 6, text: "late answer", replyToSeq: 2, status: undefined },
    { seq: 7, text: undefined, replyToSeq: undefined, status: "done" },
  ]);
});

// fails if: the reply reaches a Room the person who asked can no longer read (orchestrator's decision on #19)
it("a person removed from the Room before the post gets no reply, and the run ends without posting", async () => {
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
  const asked = await postMessage(deps, member.auth, { roomId, eventId: randomUUID(), text: "@Atlas sum it up" });
  if (!asked.ok) throw new Error(asked.error.code);
  const runId = await workingRun(deps, member.auth, roomId, agentId, asked.value.event.seq);
  const removed = await removeRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: member.auth.userId });
  if (!removed.ok) throw new Error(removed.error.code);

  const first = await postRunReply(deps, member.auth, { runId, text: "secret" });
  const again = await postRunReply(deps, member.auth, { runId, text: "secret" });

  expect(first).toEqual({ ok: true, value: { outcome: "requester_lost_access", resent: false } });
  expect(again).toEqual({ ok: true, value: { outcome: "requester_lost_access", resent: true } });
  const log = await logOf(deps, owner, roomId);
  expect(log.filter((event) => event.text === "secret")).toEqual([]);
  expect(log.filter((event) => event.status === "done")).toHaveLength(1);
});

// fails if: an agent taken out of the Room still answers in it
it("an agent taken out of the Room before the post does not answer, and the run ends without posting", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, runId } = await adaAsked(deps);
  const removed = await removeRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId });
  if (!removed.ok) throw new Error(removed.error.code);

  const post = await postRunReply(deps, owner, { runId, text: "too late" });

  expect(post).toEqual({ ok: true, value: { outcome: "agent_not_in_room", resent: false } });
  const log = await logOf(deps, owner, roomId);
  expect(log.filter((event) => event.text === "too late")).toEqual([]);
  expect(log.filter((event) => event.status === "done")).toHaveLength(1);
});

// fails if: archiving the agent in the catalog stops a run already under way, against #16 ("it ends normally")
it("an agent archived while it works still posts the reply of the run under way", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, runId } = await adaAsked(deps);
  const archived = await archiveAgent(deps, owner, agentId);
  if (!archived.ok) throw new Error(archived.error.code);

  const post = await postRunReply(deps, owner, { runId, text: "still mine" });

  expect(post).toEqual({ ok: true, value: { outcome: "posted", resent: false } });
  expect((await logOf(deps, owner, roomId)).filter((event) => event.text === "still mine")).toHaveLength(1);
});

// fails if: a run of one workspace can post through someone acting in another
it("a run of another workspace is not found and posts nothing", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, runId } = await adaAsked(deps);
  const globex = await roomWithAgent(deps, linus);

  const post = await postRunReply(deps, globex.owner, { runId, text: "intruder" });

  expect(post).toEqual({ ok: false, error: { code: "run_not_found" } });
  expect((await logOf(deps, owner, roomId)).filter((event) => event.text === "intruder")).toEqual([]);
});

// fails if: a run still queued, whose model never ran, posts a reply
it("a run that never started working posts nothing", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });

  const post = await postRunReply(deps, owner, { runId: queued?.runId ?? "", text: "early" });

  expect(post).toEqual({ ok: false, error: { code: "run_not_in_state" } });
  expect((await logOf(deps, owner, roomId)).filter((event) => event.text === "early")).toEqual([]);
});

/** Who writes in the Room as `reader` sees it, each list it was given; `until` resolves once the last is `list`. */
async function writingSeenBy(deps: TestDeps, reader: AuthContext, roomId: string) {
  const follow = await followRoom(deps, reader, { roomId });
  if (!follow.ok) throw new Error(follow.error.code);
  const lists: unknown[] = [];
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
    async until(list: unknown[]) {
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

// fails if: the Room does not see the agent writing while its run works, or still sees it once the reply is posted
it("the agent shows as writing from the moment its run works until its reply is posted", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada);
  const view = await writingSeenBy(deps, owner, roomId);
  const [queued] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  const runId = queued?.runId ?? "";

  await changeRunState(deps, owner, { runId, status: "working" });
  await view.until([{ type: "agent", id: agentId }]);
  await postRunReply(deps, owner, { runId, text: "done" });
  await view.until([]);

  // #522: in between, the same agent alone, writing or having its reply checked, as a follower happens to see it.
  expect([view.lists.at(0), view.lists.at(-1)]).toEqual([[{ type: "agent", id: agentId }], []]);
  const writing = JSON.stringify([{ type: "agent", id: agentId }]);
  const checking = JSON.stringify([
    {
      type: "agent",
      id: agentId,
      step: { kind: "checking_reply", startedAtMs: Date.parse("2026-01-01T00:00:00.000Z") },
    },
  ]);
  const between = view.lists.slice(1, -1).map((list) => JSON.stringify(list));
  expect(between.filter((seen) => seen !== writing && seen !== checking)).toEqual([]);
  await view.stop();
});

// fails if: a run that ends without posting leaves its agent writing in the Room
it("a run that ends without posting stops its agent writing too", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, runId } = await adaAsked(deps);
  const view = await writingSeenBy(deps, owner, roomId);
  await view.until([{ type: "agent", id: agentId }]);
  const removed = await removeRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId });
  if (!removed.ok) throw new Error(removed.error.code);

  await postRunReply(deps, owner, { runId, text: "nobody reads this" });

  await view.until([]);
  await view.stop();
});

// fails if: a run that stops at a limit or fails leaves its agent writing in the Room (#20, item 6)
it.each(["step_limit", "model_unavailable"] as const)(
  "a run that ends with %s stops its agent writing",
  async (outcome) => {
    const deps = makeTestDeps();
    const { owner, roomId, agentId, runId } = await adaAsked(deps);
    const view = await writingSeenBy(deps, owner, roomId);
    await view.until([{ type: "agent", id: agentId }]);

    await endRunWithoutReply(deps, owner, { runId, outcome });

    await view.until([]);
    expect(view.lists.at(-1)).toEqual([]);
    await view.stop();
  },
);

// fails if: any allowed agent emoji becomes a message rather than a reaction
it.each(["👍", "🙏", "🎉", "👋"])("a social reply containing only %s completes with a reaction", async (emoji) => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas good morning!");
  const runId = await workingRun(deps, owner, roomId, agentId, requestSeq);
  await beginGeneration(deps, owner, { runId });
  expect(await postRunReply(deps, owner, { runId, text: emoji })).toEqual({
    ok: true,
    value: { outcome: "posted", resent: false },
  });
  expect(await listGateDecisions(deps, owner, { runId })).toEqual([
    { type: "gate.released", redoCount: null, reason: null },
  ]);
  const events = await listRoomEvents(deps, owner, { roomId, limit: 50 });
  if (!events.ok) throw new Error(events.error.code);
  expect(events.value.events.filter((event) => event.type === "reaction.changed")).toMatchObject([
    { payload: { messageSeq: requestSeq, emoji } },
  ]);
});
