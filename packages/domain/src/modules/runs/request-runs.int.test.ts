import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ATLAS, mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { createAgent } from "../agents/index.ts";
import { addRoomAgent, listRoomEvents } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";

// #18, items 1 and 2: a person's message that mentions agents of the Room asks each one for a run, queued, and
// launches it.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };

/** The run states of the Room's log as `[runId, agentId, status]`, in its order. */
async function runStates(deps: TestDeps, reader: AuthContext, roomId: string) {
  const log = await listRoomEvents(deps, reader, { roomId, limit: 50 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events.flatMap((event) =>
    event.type === "run.state_changed" ? [[event.payload.runId, event.payload.agentId, event.payload.status]] : [],
  );
}

const post = (
  deps: TestDeps,
  auth: AuthContext,
  roomId: string,
  text: string,
  extra: object = {},
  eventId = randomUUID(),
) => postMessageAndRequestRuns(deps, auth, { roomId, eventId, text, ...extra });

// fails if: a mention of an agent of the Room does not ask it for exactly one queued run, or the run is not launched
// with what its workflow needs
it("a person's message mentioning an agent of the Room creates one queued run and launches it", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "we ship on Friday");

  const posted = await post(deps, owner, roomId, "@Atlas sum it up", mentionOf("@Atlas sum it up", agentId));

  expect(posted.ok).toBe(true);
  const states = await runStates(deps, owner, roomId);
  expect(states.map(([, agent, status]) => [agent, status])).toEqual([[agentId, "queued"]]);
  expect(deps.runLauncher.launched).toEqual([
    {
      runId: states[0]?.[0],
      roomId,
      agentId,
      workspaceId: owner.workspaceId,
      requestedBy: owner.userId,
      role: "owner",
    },
  ]);
});

// fails if: two agents mentioned in one message share a run, or one of them gets none
it("a message mentioning two agents of the Room creates two independent runs", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId: atlas } = await roomWithAgent(deps, ada, "we ship on Friday");
  const scout = await createAgent(deps, owner, { ...ATLAS, name: "Scout" });
  if (!scout.ok) throw new Error(scout.error.code);
  const added = await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId: scout.value.id });
  if (!added.ok) throw new Error(added.error.code);
  const text = "@Atlas and @Scout, sum it up";
  const mentions = [
    { type: "agent" as const, id: atlas },
    { type: "agent" as const, id: scout.value.id },
  ];

  await post(deps, owner, roomId, text, {
    mentions,
    mentionSpans: [
      { ...mentions[0], start: 0, end: 6 },
      { ...mentions[1], start: 11, end: 17 },
    ],
  });

  const states = await runStates(deps, owner, roomId);
  expect(states.map(([, agent, status]) => [agent, status])).toEqual([
    [atlas, "queued"],
    [scout.value.id, "queued"],
  ]);
  expect(new Set(states.map(([run]) => run)).size).toBe(2);
  expect(deps.runLauncher.launched.map((request) => request.agentId)).toEqual([atlas, scout.value.id]);
});

// fails if: a message without mentions asks someone for a run
it("a message without mentions creates no run", async () => {
  const deps = makeTestDeps();
  const { owner, roomId } = await roomWithAgent(deps, ada, "we ship on Friday");

  await post(deps, owner, roomId, "Atlas could sum it up");

  expect(await runStates(deps, owner, roomId)).toEqual([]);
  expect(deps.runLauncher.launched).toEqual([]);
});

// fails if: a mention of an agent that is not in the Room asks it for a run
it("a mention of an agent that is not in the Room creates no run: the message is refused", async () => {
  const deps = makeTestDeps();
  const { owner, roomId } = await roomWithAgent(deps, ada, "we ship on Friday");
  const outsider = await createAgent(deps, owner, { ...ATLAS, name: "Nova" });
  if (!outsider.ok) throw new Error(outsider.error.code);

  const posted = await post(deps, owner, roomId, "@Nova sum it up", {
    mentions: [{ type: "agent", id: outsider.value.id }],
    mentionSpans: [{ type: "agent", id: outsider.value.id, start: 0, end: 5 }],
  });

  expect(posted.ok).toBe(false);
  expect(await runStates(deps, owner, roomId)).toEqual([]);
  expect(deps.runLauncher.launched).toEqual([]);
});

// fails if: the same message processed again (a resend of its event_id) asks the agent for a second run, or a run
// that already started is launched again
it("processing the same message again keeps one run, launched again only while it is still queued", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "we ship on Friday");
  const text = "@Atlas sum it up";
  const eventId = randomUUID();

  await post(deps, owner, roomId, text, mentionOf(text, agentId), eventId);
  const resent = await post(deps, owner, roomId, text, mentionOf(text, agentId), eventId);
  const [[runId = ""] = []] = await runStates(deps, owner, roomId);
  await changeRunState(deps, owner, { runId, status: "working" });
  await post(deps, owner, roomId, text, mentionOf(text, agentId), eventId);

  expect(resent.ok && resent.value.resent).toBe(true);
  expect((await runStates(deps, owner, roomId)).map(([, , status]) => status)).toEqual(["queued", "working"]);
  expect(deps.runLauncher.launched.map((request) => request.runId)).toEqual([runId, runId]);
});

// fails if: a launch that failed (Temporal out of reach) fails the request of a message already stored (orchestrator's
// decision on #19), or loses the run, so neither the resend nor the worker's sweep can launch it again
it("a launch that fails still answers the stored message, the run stays queued, and the resend launches it", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada, "we ship on Friday");
  const text = "@Atlas sum it up";
  const eventId = randomUUID();
  deps.runLauncher.failNext(new Error("Temporal is out of reach"));

  const first = await post(deps, owner, roomId, text, mentionOf(text, agentId), eventId);
  const queuedAfterFailure = await runStates(deps, owner, roomId);
  const resent = await post(deps, owner, roomId, text, mentionOf(text, agentId), eventId);

  expect(first.ok && first.value.resent).toBe(false);
  expect(queuedAfterFailure.map(([, , status]) => status)).toEqual(["queued"]);
  expect(resent.ok).toBe(true);
  const states = await runStates(deps, owner, roomId);
  expect(states.map(([, , status]) => status)).toEqual(["queued"]);
  expect(deps.runLauncher.launched.map((request) => request.runId)).toEqual([states[0]?.[0]]);
  expect(deps.logger.lines.filter((line) => line.msg === "run launch failed")).toEqual([
    expect.objectContaining({ runId: `run_${states[0]?.[0]}`, roomId: `room_${roomId}` }),
  ]);
});
