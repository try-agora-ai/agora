import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { listRoomEvents, postMessage, type RoomEvent } from "../rooms/index.ts";
import { archiveRoomStoppingRuns } from "./archive-room-stopping-runs.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { stopRun } from "./stop-run.ts";

// #440: archiving a Room stops its unfinished runs as "Stop" does (#387), by who archived, against Postgres. The run's
// workflow is the worker's (archive.wf.test.ts); here the fake launcher keeps what each run was told.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };

/** Ada's Room "Launch" with Atlas and Bea in it, a run working on Ada's request, and a second request queued behind. */
async function busyRoom(deps: TestDeps) {
  const room = await roomWithAgent(deps, ada, "@Atlas file the Safari bug", { roomName: "Launch" });
  const member = await memberOfRoom(deps, room.owner, room.roomId, bea);
  const queue = async (triggerSeq: number) => {
    const [run] = await queueRuns(deps, room.owner, { roomId: room.roomId, triggerSeq, agentIds: [room.agentId] });
    if (!run) throw new Error("no run was queued");
    return run.runId;
  };
  const workingId = await queue(room.requestSeq);
  const working = await changeRunState(deps, room.owner, { runId: workingId, status: "working" });
  if (!working.ok) throw new Error(working.error.code);
  const begun = await beginGeneration(deps, room.owner, { runId: workingId });
  if (!begun.ok) throw new Error(begun.error.code);
  const queuedId = await queue(await message(deps, room.owner, room.roomId));
  return { ...room, member, workingId, queuedId, permissionsVersion: begun.value.permissionsVersion };
}

async function message(deps: TestDeps, auth: AuthContext, roomId: string) {
  const posted = await postMessage(deps, auth, { roomId, eventId: randomUUID(), text: "and the Firefox one" });
  if (!posted.ok) throw new Error(posted.error.code);
  return posted.value.event.seq;
}

const archive = (deps: TestDeps, auth: AuthContext, roomId: string, eventId = randomUUID()) =>
  archiveRoomStoppingRuns(deps, auth, { roomId, eventId });

async function eventsOf(deps: TestDeps, auth: AuthContext, roomId: string): Promise<RoomEvent[]> {
  const log = await listRoomEvents(deps, auth, { roomId, limit: 100 });
  if (!log.ok) throw new Error(log.error.code);
  return log.value.events;
}

/** The states of `runId` in the Room, without its ids, in the log's order. */
const statesOf = (events: RoomEvent[], runId: string) =>
  events.flatMap((event) => {
    if (event.type !== "run.state_changed" || event.payload.runId !== runId) return [];
    const { runId: _run, agentId: _agent, triggerSeq: _trigger, ...state } = event.payload;
    return [state];
  });

// fails if: archiving leaves the queued run to work or the working one to post, does not record who archived as who
// stopped them, does not tell the working run, or its line does not say how many (#440)
it("archiving removes the queued run and stops the working one, by who archived, and the line says how many", async () => {
  const deps = makeTestDeps();
  const room = await busyRoom(deps);

  const archived = await archive(deps, room.owner, room.roomId);

  expect(archived.ok && archived.value.event.type === "room.archived" && archived.value.event.payload).toEqual({
    cancelled: { runs: 2, approvals: 0 },
  });
  expect(deps.runLauncher.stops).toEqual([room.workingId]);
  const posted = await postRunReply(deps, room.owner, {
    runId: room.workingId,
    text: "canary-440 the reply",
    permissionsVersion: room.permissionsVersion,
  });
  expect(posted).toEqual({ ok: true, value: { outcome: "stopped", resent: false } });
  const events = await eventsOf(deps, room.owner, room.roomId);
  expect(events.filter((event) => event.type === "message.posted" && event.author.type === "agent")).toEqual([]);
  expect(statesOf(events, room.queuedId)).toEqual([
    { status: "queued" },
    { status: "cancelled", reason: "removed_from_queue", requestedBy: room.owner.userId, stoppedBy: room.owner.userId },
  ]);
  expect(statesOf(events, room.workingId).at(-1)).toEqual({
    status: "cancelled",
    reason: "stopped",
    requestedBy: room.owner.userId,
    stoppedBy: room.owner.userId,
    actions: [],
  });
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ msg: "room archive cancelled runs", runs: 2, approvals: 0 }),
  );
});

// fails if: a resend of the archive or a second archive stops, tells or counts anything again (#440)
it("a resend of the archive tells nothing again, and archiving again is refused", async () => {
  const deps = makeTestDeps();
  const room = await busyRoom(deps);
  const eventId = randomUUID();
  const first = await archive(deps, room.owner, room.roomId, eventId);

  const resent = await archive(deps, room.owner, room.roomId, eventId);
  const again = await archive(deps, room.owner, room.roomId);

  expect(resent.ok && resent.value.resent && resent.value.event).toEqual(first.ok && first.value.event);
  expect(again).toEqual({ ok: false, error: { code: "room_archived" } });
  expect(deps.runLauncher.stops).toEqual([room.workingId]);
  const archives = (await eventsOf(deps, room.owner, room.roomId)).filter((event) => event.type === "room.archived");
  expect(archives).toHaveLength(1);
});

// fails if: the archive takes for its own a run a person stopped before it, or counts it (#440)
it("a run a person stopped before the archive stays theirs, and the archive does not count it", async () => {
  const deps = makeTestDeps();
  const room = await busyRoom(deps);
  const stopped = await stopRun(deps, room.member, {
    roomId: room.roomId,
    runId: room.workingId,
    eventId: randomUUID(),
  });
  expect(stopped.ok).toBe(true);

  const archived = await archive(deps, room.owner, room.roomId);

  expect(archived.ok && archived.value.event.type === "room.archived" && archived.value.event.payload).toEqual({
    cancelled: { runs: 1, approvals: 0 },
  });
  expect(deps.runLauncher.stops).toEqual([room.workingId]);
  await postRunReply(deps, room.owner, {
    runId: room.workingId,
    text: "canary-440 the reply",
    permissionsVersion: room.permissionsVersion,
  });
  expect(statesOf(await eventsOf(deps, room.owner, room.roomId), room.workingId).at(-1)).toMatchObject({
    reason: "stopped",
    stoppedBy: room.member.userId,
  });
});

// fails if: a message posted just before the archive gets a run queued after it, which the archive never stopped
it("a run asked for after the archive is not queued", async () => {
  const deps = makeTestDeps();
  const room = await roomWithAgent(deps, ada, "@Atlas file the Safari bug", { roomName: "Launch" });
  expect((await archive(deps, room.owner, room.roomId)).ok).toBe(true);

  const queued = await queueRuns(deps, room.owner, {
    roomId: room.roomId,
    triggerSeq: room.requestSeq,
    agentIds: [room.agentId],
  });

  expect(queued).toEqual([]);
  expect((await eventsOf(deps, room.owner, room.roomId)).some((event) => event.type === "run.state_changed")).toBe(
    false,
  );
});
