import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { callWithLines, fakeCallMedia, fakeCallServices, fakeMeetingGateway } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { roomWithAgent } from "../../testing/runs.ts";
import { changeRunState, postRunReply } from "../runs/index.ts";
import { saveCallInvite } from "./calls.repo.ts";
import { endCall } from "./end-call.ts";
import { getRoomCall, listRoomCalls } from "./room-calls.ts";
import { startCall } from "./start-call.ts";

// #1043: the Room's Meetings: each call with its transcript and the summary its first agent posted.

const ada = { subject: "ada", email: "ada@acme.test", name: "Ada" };
const bea = { subject: "bea", email: "bea@globex.test", name: "Bea" };

function testDeps() {
  let now = new Date("2026-11-10T12:00:00.000Z");
  const deps = makeTestDeps({
    calls: fakeCallServices(),
    callMedia: fakeCallMedia(),
    meetingGateway: fakeMeetingGateway(),
    clock: { now: () => now },
  });
  return { deps, later: (minutes: number) => (now = new Date(now.getTime() + minutes * 60_000)) };
}

// fails if: the calls come out of order, a line or the summary is counted for the wrong call, or the end is lost
it("lists the Room's calls newest first, with their lines, agents and whether a summary was posted", async () => {
  const { deps, later } = testDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const first = await callWithLines(deps, owner, { roomId, agentId, lines: ["Hello.", "The deadline?"], end: false });
  later(30);
  await endCall(deps, owner, { roomId, callId: first.callId });
  const [summaryRun] = deps.runLauncher.launched;
  if (!summaryRun) throw new Error("no summary was asked for");
  await changeRunState(deps, owner, { runId: summaryRun.runId, status: "working" });
  const posted = await postRunReply(deps, owner, { runId: summaryRun.runId, text: "## Decisions\n- Ship Friday" });
  if (!posted.ok) throw new Error(posted.error.code);
  later(60);
  const second = await callWithLines(deps, owner, { roomId, agentId, lines: ["Next week."], end: false });

  const listed = await listRoomCalls(deps, owner, roomId);

  expect(
    listed.ok && listed.value.map(({ callId, state, lines, hasSummary }) => [callId, state, lines, hasSummary]),
  ).toEqual([
    [second.callId, "active", 1, false],
    [first.callId, "ended", 2, true],
  ]);
  // fails if: a call inside the Room is named as a Google Meet call (#1293)
  expect(listed.ok && listed.value[1]).toMatchObject({
    platform: "livekit",
    title: "Room call",
    startedAt: new Date("2026-11-10T12:00:00.000Z"),
    endedAt: new Date("2026-11-10T12:30:00.000Z"),
    scheduledFor: null,
    agents: [{ agentId, name: "Atlas" }],
  });
});

// fails if: the page leaves out a line, takes one of another call, or misses the reply to the call's end
it("a call's page has every line spoken in it, in order, and its summary", async () => {
  const { deps, later } = testDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const first = await callWithLines(deps, owner, { roomId, agentId, lines: ["One.", "Two."], end: true });
  const [summaryRun] = deps.runLauncher.launched;
  if (!summaryRun) throw new Error("no summary was asked for");
  await changeRunState(deps, owner, { runId: summaryRun.runId, status: "working" });
  const posted = await postRunReply(deps, owner, { runId: summaryRun.runId, text: "We said one and two." });
  if (!posted.ok) throw new Error(posted.error.code);
  later(10);
  const second = await callWithLines(deps, owner, { roomId, agentId, lines: ["Three."], end: true });

  const page = await getRoomCall(deps, owner, { roomId, callId: first.callId });
  const other = await getRoomCall(deps, owner, { roomId, callId: second.callId });

  if (!page.ok || !other.ok) throw new Error("a call was not read");
  expect(page.value.transcript.map((line) => [line.speaker.name, line.text])).toEqual([
    ["Ada", "One."],
    ["Ada", "Two."],
  ]);
  expect(posted.value.outcome).toBe("posted");
  expect(page.value.summary).toEqual({ seq: expect.any(Number), agentId, text: "We said one and two." });
  expect(other.value.transcript.map((line) => line.text)).toEqual(["Three."]);
  expect(other.value.summary).toBeNull();
});

// fails if: a call an invite set for later reads as live before any bot is in the meeting
it("a call a calendar invite set for later is scheduled until a bot is let in", async () => {
  const { deps } = testDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ada);
  const started = await startCall(deps, owner, {
    roomId,
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    agentIds: [agentId],
    eventId: randomUUID(),
  });
  if (!started.ok) throw new Error(started.error.code);
  const startsAt = new Date("2026-11-10T15:00:00.000Z");
  await saveCallInvite(deps.db, owner, {
    id: randomUUID(),
    agentId,
    uid: "event-1",
    sequence: 0,
    roomId,
    callId: started.value.callId,
    startsAt,
    createdAt: new Date("2026-11-10T12:00:00.000Z"),
  });

  const listed = await listRoomCalls(deps, owner, roomId);

  expect(listed.ok && listed.value.map(({ state, scheduledFor }) => [state, scheduledFor])).toEqual([
    ["scheduled", startsAt],
  ]);
});

// fails if: a person of another workspace reads a Room's calls, or a call is read through a Room that is not its own
it("someone of another workspace finds neither the Room's calls nor a call through another Room", async () => {
  const { deps } = testDeps();
  const mine = await roomWithAgent(deps, ada);
  const theirs = await roomWithAgent(deps, bea);
  const call = await callWithLines(deps, mine.owner, { ...mine, lines: ["Private."], end: true });

  expect(await listRoomCalls(deps, theirs.owner, mine.roomId)).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  expect(await getRoomCall(deps, theirs.owner, { roomId: mine.roomId, callId: call.callId })).toEqual({
    ok: false,
    error: { code: "room_not_found" },
  });
  expect(await getRoomCall(deps, theirs.owner, { roomId: theirs.roomId, callId: call.callId })).toEqual({
    ok: false,
    error: { code: "not_found" },
  });
  expect(await listRoomCalls(deps, theirs.owner, theirs.roomId)).toEqual({ ok: true, value: [] });
});
