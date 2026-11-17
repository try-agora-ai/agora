import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { ownerOfNewWorkspace } from "../../testing/people.ts";
import { memberOfRoom, mentionOf, roomWithAgent } from "../../testing/runs.ts";
import { listRoomEvents, type RoomEvent } from "../rooms/index.ts";
import { changeRunState } from "./change-run-state.ts";
import { queueRuns } from "./queue-runs.ts";
import { postMessageAndRequestRuns } from "./request-runs.ts";
import { buildRunContext } from "./run-context.ts";
import { launchSteerFallbackRuns, takeRunSteering } from "./run-steering.ts";
import { stopRun } from "./stop-run.ts";

// ADR-0122: a person's message that calls an agent working in the Room goes into that run at its next step, and a
// run that ends without reading it queues a run for it; no message is lost and none is answered twice.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const bob = { subject: "google-bob", email: "bob@globex.test", name: "Bob" };

/** Ada's Room with Atlas working on her request, and Bea an active member of it. */
async function workingRun(deps: TestDeps) {
  const { owner, roomId, agentId, requestSeq } = await roomWithAgent(deps, ada, "@Atlas when do we ship?");
  const member = await memberOfRoom(deps, owner, roomId, bea);
  const [run] = await queueRuns(deps, owner, { roomId, triggerSeq: requestSeq, agentIds: [agentId] });
  if (!run) throw new Error("no run was queued");
  const working = await changeRunState(deps, owner, { runId: run.runId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  return { owner, member, roomId, agentId, runId: run.runId, requestSeq };
}

async function post(
  deps: TestDeps,
  auth: AuthContext,
  roomId: string,
  agentId: string,
  text: string,
  eventId?: string,
) {
  const posted = await postMessageAndRequestRuns(deps, auth, {
    roomId,
    eventId: eventId ?? randomUUID(),
    text,
    ...mentionOf(text, agentId),
  });
  if (!posted.ok) throw new Error(posted.error.code);
  return posted.value.event.seq;
}

const eventsOf = async (deps: TestDeps, auth: AuthContext, roomId: string): Promise<RoomEvent[]> => {
  const log = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events;
};

const queuedOn = (events: RoomEvent[]) =>
  events.flatMap((event) =>
    event.type === "run.state_changed" && event.payload.status === "queued" ? [event.payload.triggerSeq] : [],
  );

const receipts = (events: RoomEvent[]) =>
  events.flatMap((event) => (event.type === "run.messages_read" ? [event.payload] : []));

// fails if: a message to an agent at work queues a second run instead of going into the one working, or the run's next
// step does not read it, or the Room is not told it was read
it("a message to an agent at work goes into its run, which reads it at its next step with a receipt", async () => {
  const deps = makeTestDeps();
  const { owner, member, roomId, agentId, runId, requestSeq } = await workingRun(deps);

  const seq = await post(deps, member, roomId, agentId, "@Atlas also check the Safari bug");

  expect(queuedOn(await eventsOf(deps, owner, roomId))).toEqual([requestSeq]);
  expect(deps.runLauncher.launched).toEqual([]);
  const read = await takeRunSteering(deps, owner, { runId });
  expect(read).toHaveLength(1);
  expect(read[0]).toContain("[Bea]: @Atlas also check the Safari bug");
  expect(receipts(await eventsOf(deps, member, roomId))).toEqual([{ runId, agentId, messageSeqs: [seq] }]);
  // Read once: the next step finds nothing more.
  expect(await takeRunSteering(deps, owner, { runId })).toEqual([]);
});

// fails if: a generation that starts again (a retried attempt) loses the steer its run already read
it("the context of the run, built again, ends with the steers it read", async () => {
  const deps = makeTestDeps();
  const { owner, member, roomId, agentId, runId } = await workingRun(deps);
  await post(deps, member, roomId, agentId, "@Atlas only the mobile numbers");
  await takeRunSteering(deps, owner, { runId });

  const context = await buildRunContext(deps, owner, { runId, contextTokens: 10_000 });

  if (!context.ok) throw new Error(context.error.code);
  expect(context.value.messages.at(-2)).toContain("[Ada]: @Atlas when do we ship?");
  expect(context.value.messages.at(-1)).toContain("[Bea]: @Atlas only the mobile numbers");
});

// fails if: a steer the run never read is lost when the run ends, or its run is not asked by who wrote it
it("a run that ends before reading a steer queues a run for it, asked by who wrote it", async () => {
  const deps = makeTestDeps();
  const { owner, member, roomId, agentId, runId, requestSeq } = await workingRun(deps);
  const seq = await post(deps, member, roomId, agentId, "@Atlas and the Android numbers?");

  const ended = await changeRunState(deps, owner, { runId, status: "done", outcome: "requester_lost_access" });

  expect(ended.ok).toBe(true);
  const events = await eventsOf(deps, owner, roomId);
  expect(queuedOn(events)).toEqual([requestSeq, seq]);
  expect(receipts(events)).toEqual([]);
  // Ended, the run reads nothing more: the steer has its own run now.
  expect(await takeRunSteering(deps, owner, { runId })).toEqual([]);
  await launchSteerFallbackRuns(deps, owner, runId);
  expect(
    deps.runLauncher.launched.map(({ agentId: agent, requestedBy, role }) => ({ agent, requestedBy, role })),
  ).toEqual([{ agent: agentId, requestedBy: member.userId, role: "member" }]);
});

// fails if: a steer is both read and given a run of its own when the run ends after reading it
it("a steer the run read gets no run of its own when the run ends", async () => {
  const deps = makeTestDeps();
  const { owner, member, roomId, agentId, runId, requestSeq } = await workingRun(deps);
  await post(deps, member, roomId, agentId, "@Atlas in euros please");
  await takeRunSteering(deps, owner, { runId });

  await changeRunState(deps, owner, { runId, status: "done", outcome: "requester_lost_access" });

  expect(queuedOn(await eventsOf(deps, owner, roomId))).toEqual([requestSeq]);
});

// fails if: a message to an agent whose run someone stopped goes into that run, which will never read it, instead of
// queueing a fresh request ("Stop and send")
it("after a stop, a message to the agent queues a fresh request instead of steering the stopped run", async () => {
  const deps = makeTestDeps();
  const { owner, member, roomId, agentId, runId, requestSeq } = await workingRun(deps);
  const stopped = await stopRun(deps, member, { roomId, runId, eventId: randomUUID() });
  if (!stopped.ok) throw new Error(stopped.error.code);

  const seq = await post(deps, member, roomId, agentId, "@Atlas start over with the Safari bug");

  expect(queuedOn(await eventsOf(deps, owner, roomId))).toEqual([requestSeq, seq]);
  expect(await takeRunSteering(deps, owner, { runId })).toEqual([]);
});

// fails if: the resend of a steered message, its answer lost, queues a run of its own
it("the resend of a steered message queues nothing", async () => {
  const deps = makeTestDeps();
  const { owner, member, roomId, agentId, requestSeq } = await workingRun(deps);
  const eventId = randomUUID();
  await post(deps, member, roomId, agentId, "@Atlas also the tablets", eventId);

  await post(deps, member, roomId, agentId, "@Atlas also the tablets", eventId);

  expect(queuedOn(await eventsOf(deps, owner, roomId))).toEqual([requestSeq]);
  expect(deps.runLauncher.launched).toEqual([]);
});

// fails if: another workspace reads a run's steers, or its attempt marks them read so the run never gets them
it("two workspaces: another workspace's step reads none of a run's steers", async () => {
  const deps = makeTestDeps();
  const { owner, member, roomId, agentId, runId } = await workingRun(deps);
  await post(deps, member, roomId, agentId, "@Atlas the private numbers");
  const stranger = (await ownerOfNewWorkspace(deps, bob, "Globex")).auth;

  expect(await takeRunSteering(deps, stranger, { runId })).toEqual([]);

  expect(await takeRunSteering(deps, owner, { runId })).toHaveLength(1);
});
