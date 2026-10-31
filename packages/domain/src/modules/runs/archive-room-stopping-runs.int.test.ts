import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { afterEach, expect, it } from "vitest";
import type { AuthContext } from "../../platform/auth-context.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { type FakeLinearMcpServer, startFakeLinearMcpServer } from "../../testing/fake-linear-mcp-server.ts";
import { collectionInRoom } from "../../testing/library.ts";
import { personIn } from "../../testing/people.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { giveAtlasTools, linearTool, toolServerFor } from "../../testing/tools.ts";
import {
  addRoomAgent,
  archiveRoom,
  createRoom,
  listRoomEvents,
  postMessage,
  type RoomEvent,
  restoreRoom,
} from "../rooms/index.ts";
import { archiveRoomStoppingRuns } from "./archive-room-stopping-runs.ts";
import { beginGeneration } from "./begin-generation.ts";
import { changeRunState } from "./change-run-state.ts";
import { decideApproval } from "./decide-approval.ts";
import { postRunReply } from "./post-run-reply.ts";
import { queueRuns } from "./queue-runs.ts";
import { requestApproval } from "./request-approval.ts";
import { resumeAfterDecision } from "./resume-after-decision.ts";
import { findRun } from "./runs.repo.ts";
import { stopRun } from "./stop-run.ts";

// #440: archiving a Room stops its unfinished runs as "Stop" does (#387), by who archived, against Postgres. The run's
// workflow is the worker's (archive.wf.test.ts); here the fake launcher keeps what each run was told.

type TestDeps = ReturnType<typeof makeTestDeps>;

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "google-bea", email: "bea@acme.test", name: "Bea" };
const TOKEN = "lin_api_dedicated-account";

let linear: FakeLinearMcpServer | undefined;
afterEach(async () => {
  await linear?.close();
  linear = undefined;
});

/**
 * Ada's workspace with Atlas, and her Room "Launch", not the General, which is never archived, with Atlas in it and
 * her request there (`requestSeq`).
 */
async function launchRoom(deps: TestDeps) {
  const { owner, agentId } = await roomWithAgent(deps, ada);
  const created = await createRoom(deps, owner, { name: "Launch" });
  if (!created.ok) throw new Error(created.error.code);
  const roomId = created.value.id;
  const added = await addRoomAgent(deps, owner, { roomId, eventId: randomUUID(), agentId });
  if (!added.ok) throw new Error(added.error.code);
  return { owner, agentId, roomId, requestSeq: await message(deps, owner, roomId) };
}

/** Ada's Room "Launch" with Atlas and Bea in it, a run working on Ada's request, and a second request queued behind. */
async function busyRoom(deps: TestDeps) {
  const room = await launchRoom(deps);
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
  expect((await findRun(deps.db, room.owner, room.queuedId))?.status).toBe("cancelled");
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
  expect(events.find((event) => event.type === "room.archived")?.payload).toEqual({
    cancelled: { runs: 2, approvals: 0 },
  });
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({
      msg: "room archive cancelled runs",
      roomId: toPublicId("room", room.roomId),
      actorId: toPublicId("user", room.owner.userId),
      runs: 2,
      approvals: 0,
    }),
  );
});

// fails if: a resend of the archive does not tell again the run it stopped (ADR-0071, Idempotence), or a resend or a
// second archive stops or counts anything again (#440)
it("a resend of the archive tells the stopped run again, and archiving again is refused", async () => {
  const deps = makeTestDeps();
  const room = await busyRoom(deps);
  const eventId = randomUUID();
  const first = await archive(deps, room.owner, room.roomId, eventId);

  const resent = await archive(deps, room.owner, room.roomId, eventId);
  const again = await archive(deps, room.owner, room.roomId);

  expect(resent.ok && resent.value.resent && resent.value.event).toEqual(first.ok && first.value.event);
  expect(again).toEqual({ ok: false, error: { code: "room_archived" } });
  expect(deps.runLauncher.stops).toEqual([room.workingId, room.workingId]);
  const archives = (await eventsOf(deps, room.owner, room.roomId)).filter((event) => event.type === "room.archived");
  expect(archives).toHaveLength(1);
  expect(deps.logger.lines.filter((line) => line.msg === "room archive cancelled runs")).toHaveLength(1);
});

// fails if: the archive takes for its own a run a person stopped before it, counts it, or its resend tells it (#440)
it("a run a person stopped before the archive stays theirs, and the archive does not count it", async () => {
  const deps = makeTestDeps();
  const room = await busyRoom(deps);
  const stopped = await stopRun(deps, room.member, {
    roomId: room.roomId,
    runId: room.workingId,
    eventId: randomUUID(),
  });
  expect(stopped.ok).toBe(true);

  const eventId = randomUUID();
  const archived = await archive(deps, room.owner, room.roomId, eventId);
  await archive(deps, room.owner, room.roomId, eventId);

  expect(archived.ok && archived.value.event.type === "room.archived" && archived.value.event.payload).toEqual({
    cancelled: { runs: 1, approvals: 0 },
  });
  // Told once, by Bea's stop: neither the archive nor its resend tells a run that is not theirs.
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
  const room = await launchRoom(deps);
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

/** Ada's Room "Launch" with Atlas given the Linear Tool, and a run of Atlas working, which asks with `ask`. */
async function roomWithLinear() {
  linear = await startFakeLinearMcpServer(TOKEN);
  const deps = makeTestDeps({ toolServer: toolServerFor(linear) });
  const room = await launchRoom(deps);
  const { collectionId } = await collectionInRoom(deps, room.owner, room.roomId, {
    name: "Engineering",
    source: { name: "Engineering wiki", kind: "notion" },
    documents: [],
  });
  const toolId = await linearTool(deps, room.owner, linear, { token: TOKEN, audienceCollectionId: collectionId });
  await giveAtlasTools(deps, room.owner, room.agentId, [toolId]);
  const [queued] = await queueRuns(deps, room.owner, {
    roomId: room.roomId,
    triggerSeq: room.requestSeq,
    agentIds: [room.agentId],
  });
  if (!queued) throw new Error("no run was queued");
  const runId = queued.runId;
  await changeRunState(deps, room.owner, { runId, status: "working" });
  const begun = await beginGeneration(deps, room.owner, { runId });
  if (!begun.ok) throw new Error(begun.error.code);
  const ask = (park: number) =>
    requestApproval(deps, room.owner, {
      runId,
      park,
      permissionsVersion: begun.value.permissionsVersion,
      action: { toolId, toolName: "Linear", operation: "create_issue", args: { title: "Safari", team: "ENG" } },
      ttlMs: 60_000,
    });
  return { deps, ...room, runId, ask };
}

const approvalOf = (asked: Awaited<ReturnType<Awaited<ReturnType<typeof roomWithLinear>>["ask"]>>) => {
  if (!asked.ok || asked.value.kind !== "requested") throw new Error("the approval was not requested");
  return asked.value.approvalId;
};

// fails if: the archive does not stop a run waiting for a decision, counts an approval already decided, or lets the
// stopped run ask again (#440)
it("archiving a run waiting for a decision stops it, and the line counts only its pending approval", async () => {
  const room = await roomWithLinear();
  // Two requests, each declined: the run goes on and asks again, and the third waits.
  for (const park of [1, 2]) {
    const approvalId = approvalOf(await room.ask(park));
    const decided = await decideApproval(room.deps, room.owner, {
      roomId: room.roomId,
      approvalId,
      eventId: randomUUID(),
      decision: "decline",
    });
    expect(decided.ok).toBe(true);
    await resumeAfterDecision(room.deps, room.owner, { runId: room.runId, approvalId });
  }
  approvalOf(await room.ask(3));

  const archived = await archive(room.deps, room.owner, room.roomId);
  const askedAfter = await room.ask(4);

  expect(archived.ok && archived.value.event.type === "room.archived" && archived.value.event.payload).toEqual({
    cancelled: { runs: 1, approvals: 1 },
  });
  expect(room.deps.runLauncher.stops).toEqual([room.runId]);
  expect(askedAfter.ok && askedAfter.value.kind === "ended" && askedAfter.value.ended.outcome).toBe("stopped");
  expect(statesOf(await eventsOf(room.deps, room.owner, room.roomId), room.runId).at(-1)).toMatchObject({
    reason: "stopped",
    stoppedBy: room.owner.userId,
  });
});

// fails if: a run of a Room archived without its runs stopped (#439) asks for an approval there
it("a run nobody stopped in an archived Room asks for no approval, and ends with nothing posted", async () => {
  const room = await roomWithLinear();
  // As an archive of #439, before the runs module stopped the Room's runs.
  expect((await archiveRoom(room.deps, room.owner, { roomId: room.roomId, eventId: randomUUID() })).ok).toBe(true);

  const asked = await room.ask(1);

  expect(asked.ok && asked.value.kind === "ended" && asked.value.ended.outcome).toBe("nothing_posted");
  const events = await eventsOf(room.deps, room.owner, room.roomId);
  expect(events.filter((event) => event.type === "approval.requested")).toEqual([]);
  expect(statesOf(events, room.runId).at(-1)).toEqual({
    status: "cancelled",
    reason: "nothing_posted",
    requestedBy: room.owner.userId,
  });
});

// fails if: a run of a Room archived without its runs stopped (#439) posts its reply there, or the log does not read
// that archive, without a count, and the restore after it
it("a run nobody stopped in an archived Room posts nothing, and ends with nothing posted", async () => {
  const deps = makeTestDeps();
  const room = await busyRoom(deps);
  const archived = await archiveRoom(deps, room.owner, { roomId: room.roomId, eventId: randomUUID() });
  expect(archived.ok && archived.value.event.payload).toEqual({});

  const posted = await postRunReply(deps, room.owner, {
    runId: room.workingId,
    text: "canary-440 the reply",
    permissionsVersion: room.permissionsVersion,
  });
  await restoreRoom(deps, room.owner, { roomId: room.roomId, eventId: randomUUID() });

  expect(posted).toEqual({ ok: true, value: { outcome: "nothing_posted", resent: false } });
  const events = await eventsOf(deps, room.owner, room.roomId);
  expect(events.filter((event) => event.type === "message.posted" && event.author.type === "agent")).toEqual([]);
  expect(statesOf(events, room.workingId).at(-1)).toEqual({
    status: "cancelled",
    reason: "nothing_posted",
    requestedBy: room.owner.userId,
  });
  expect(
    events.flatMap((event) =>
      event.type === "room.archived" || event.type === "room.restored" ? [[event.type, event.payload]] : [],
    ),
  ).toEqual([
    ["room.archived", {}],
    ["room.restored", {}],
  ]);
});

// fails if: a run the archive could not tell is lost: the archive must still succeed and say which run, by its id
it("a run the archive could not tell is logged, and the archive goes through", async () => {
  const deps = makeTestDeps();
  const room = await busyRoom(deps);
  deps.runLauncher.failNext(new Error("Temporal out of reach"));

  const archived = await archive(deps, room.owner, room.roomId);

  expect(archived.ok).toBe(true);
  expect(deps.runLauncher.stops).toEqual([]);
  expect(deps.logger.lines).toContainEqual(
    expect.objectContaining({ msg: "run stop not told to the run", runId: toPublicId("run", room.workingId) }),
  );
});

// fails if: the General is archived, or its refusal stops a run or keeps its reply out (decision 4 of epic #437)
it("archiving the General is refused, and its runs go on", async () => {
  const deps = makeTestDeps();
  const room = await roomWithAgent(deps, ada, "@Atlas file the Safari bug");
  const [run] = await queueRuns(deps, room.owner, {
    roomId: room.roomId,
    triggerSeq: room.requestSeq,
    agentIds: [room.agentId],
  });
  if (!run) throw new Error("no run was queued");
  await changeRunState(deps, room.owner, { runId: run.runId, status: "working" });
  const begun = await beginGeneration(deps, room.owner, { runId: run.runId });
  if (!begun.ok) throw new Error(begun.error.code);

  const archived = await archive(deps, room.owner, room.roomId);
  const posted = await postRunReply(deps, room.owner, {
    runId: run.runId,
    text: "Filed it.",
    permissionsVersion: begun.value.permissionsVersion,
  });

  expect(archived).toEqual({ ok: false, error: { code: "default_room_not_archivable" } });
  expect(deps.runLauncher.stops).toEqual([]);
  expect(posted).toEqual({ ok: true, value: { outcome: "posted", resent: false } });
});

// fails if: someone who may not write in the Room gets a run queued there
it("a person who is not in the Room gets no run queued there", async () => {
  const deps = makeTestDeps();
  const room = await launchRoom(deps);
  const outsider = await personIn(deps, room.owner.workspaceId, bea, "member");

  const queued = await queueRuns(deps, outsider.auth, {
    roomId: room.roomId,
    triggerSeq: room.requestSeq,
    agentIds: [room.agentId],
  });

  expect(queued).toEqual([]);
});
