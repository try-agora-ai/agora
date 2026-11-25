import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import { fakeCallMedia, recordingCallSessions } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { holdingRoom, startAndWait } from "../../testing/locks.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { listEvents, removeRoomMember } from "../rooms/index.ts";
import { postRunReply, startRunWorking } from "../runs/index.ts";
import { receiveBridgeUtterance, takeBridgeSpeech } from "./call-bridge.ts";
import { listCallAgents, setCallAgentPresence } from "./calls.repo.ts";
import { endCallBySystem } from "./end-call.ts";
import { getActiveCall } from "./get-active-call.ts";
import { claimMeeting, queuedMeetingGateway, reportMeetingState } from "./meeting-gateway-queue.ts";
import { speakCallReply } from "./speak-call-reply.ts";
import { startCall } from "./start-call.ts";
import { takeCallTurn } from "./take-call-turn.ts";

const ADA = { subject: "ada", email: "ada@acme.test", name: "Ada" };
const BOB = { subject: "bob", email: "bob@acme.test", name: "Bob" };
const ZED = { subject: "zed", email: "zed@globex.test", name: "Zed" };

// fails if: a turn of a member removed while it was being written reaches the Room after the removal (#1216): whether
// they are heard is decided under the Room's lock, not before it
it("a turn of a member removed meanwhile is not written after the removal", async () => {
  const deps = makeTestDeps({ callMedia: fakeCallMedia() });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ADA);
  const bob = await memberOfRoom(deps, owner, roomId, BOB);
  const started = await startCall(deps, owner, { roomId, agentIds: [agentId], eventId: randomUUID() });
  if (!started.ok) throw new Error(started.error.code);
  const callId = started.value.callId;

  const [removal, turn] = await holdingRoom(roomId, async () => {
    // The removal waits at the Room's row first; the turn reads everything it reads before the lock behind it.
    const removed = await startAndWait(1, () =>
      removeRoomMember(deps, owner, { roomId, eventId: randomUUID(), userId: bob.userId }),
    );
    const written = await startAndWait(2, () =>
      receiveBridgeUtterance(deps, {
        callId,
        speaker: toPublicId("user", bob.userId),
        key: "bob-1",
        text: "One last thing.",
        durationMs: 900,
      }),
    );
    return [removed.pending, written.pending] as const;
  });

  expect((await removal).ok).toBe(true);
  expect(await turn).toEqual({ ok: true, value: null });
  const events = await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 });
  expect(events.filter((event) => event.type === "call.utterance")).toEqual([]);
});

const MEET = "https://meet.google.com/abc-defg-hij";

/** #1255: `account`'s Room with Atlas, taken to a Google Meet whose gateway reports `state` once it took it. */
async function meetingCall(state: "lobby" | "in_call" = "in_call", account = ADA) {
  const recorded = recordingCallSessions();
  const base = makeTestDeps({ callMedia: fakeCallMedia(), calls: { sessions: recorded.sessions } });
  const deps = { ...base, meetingGateway: queuedMeetingGateway(base) };
  const { owner, roomId, agentId } = await roomWithAgent(deps, account);
  const started = await startCall(deps, owner, {
    roomId,
    meetingUrl: MEET,
    agentIds: [agentId],
    eventId: randomUUID(),
  });
  if (!started.ok) throw new Error(started.error.code);
  const callId = started.value.callId;
  if ((await claimMeeting(deps))?.callId !== callId) throw new Error("the meeting was not claimed");
  await reportMeetingState(deps, { callId, state });
  const external = (key: string, name: string | null, text: string) =>
    receiveBridgeUtterance(deps, { callId, speaker: { name }, key, text, durationMs: 900 });
  const calls = async () => {
    const events = await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 });
    return events.filter((event) => event.type.startsWith("call.") && event.type !== "call.started");
  };
  return { deps, owner, roomId, callId, external, calls, told: recorded.told };
}

// fails if: an external speaker's turn is written before the gateway gave the notice in the meeting, without the name
// the meeting showed, with someone's `user_…`, or without telling the call's workflow (#1255)
it("writes an external speaker's turn by the name the meeting showed, only once the gateway is in", async () => {
  const lobby = await meetingCall("lobby", ZED);
  expect(await lobby.external("t1", "Carol", "Hello there.")).toEqual({ ok: true, value: null });
  expect(await lobby.calls()).toEqual([]);

  const meeting = await meetingCall("in_call");
  await meeting.external("t1", "Carol", "Shall we start?");
  await meeting.external("t2", null, "Yes, go ahead.");
  expect((await meeting.calls()).map((event) => event.payload)).toEqual([
    { callId: meeting.callId, speaker: { name: "Carol" }, text: "Shall we start?", durationMs: 900 },
    { callId: meeting.callId, speaker: { name: "Participant" }, text: "Yes, go ahead.", durationMs: 900 },
  ]);
  expect(meeting.told.filter((one) => one.kind === "line")).toHaveLength(2);
});

// fails if: an external speaker is written in a call inside a Room, where only members are heard by their track
it("writes no external speaker in a call inside a Room", async () => {
  const deps = makeTestDeps({ callMedia: fakeCallMedia() });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ADA);
  const started = await startCall(deps, owner, { roomId, agentIds: [agentId], eventId: randomUUID() });
  if (!started.ok) throw new Error(started.error.code);

  const turn = await receiveBridgeUtterance(deps, {
    callId: started.value.callId,
    speaker: { name: "Carol" },
    key: "t1",
    text: "Hello.",
    durationMs: 500,
  });

  expect(turn).toEqual({ ok: true, value: null });
  const events = await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 });
  expect(events.filter((event) => event.type === "call.utterance")).toEqual([]);
});

// fails if: "stop transcribing" is written as a line, the Room is not shown the pause, or a line after it is written
it("pauses the transcription when someone says so: the Room shows it, and no line is written after it", async () => {
  const meeting = await meetingCall();
  await meeting.external("t1", "Carol", "Before the pause.");

  expect(await meeting.external("t2", "Dan", "Atlas, para de transcrever.")).toEqual({ ok: true, value: null });
  expect(await meeting.external("t3", "Carol", "After the pause.")).toEqual({ ok: true, value: null });
  expect(await meeting.external("t4", "Dan", "Stop transcribing.")).toEqual({ ok: true, value: null });

  expect((await meeting.calls()).map((event) => [event.type, event.author])).toEqual([
    ["call.utterance", { type: "system" }],
    ["call.transcription_paused", { type: "system" }],
  ]);
  const active = await getActiveCall(meeting.deps, meeting.owner, meeting.roomId);
  expect(active.ok && active.value?.callId).toBe(meeting.callId);
});

// fails if: "<agent>, leave" is written as a line instead of ending the call and taking the gateway out of the meeting
it("ends the call when someone tells the agent to leave, and the gateway is asked out", async () => {
  const meeting = await meetingCall();

  expect(await meeting.external("t1", "Carol", "Atlas, sai.")).toEqual({ ok: true, value: null });

  // #1278: no line was written, so the system says there is nothing to summarize.
  expect((await meeting.calls()).map((event) => event.type)).toEqual(["call.ended", "call.nothing_to_summarize"]);
  const logged = await listEvents(meeting.deps.db, meeting.owner, { roomId: meeting.roomId, after: 0, limit: 100 });
  expect(logged.find((event) => event.type === "call.ended")?.payload).toEqual({
    callId: meeting.callId,
    reason: "meeting_left",
  });
  expect(await reportMeetingState(meeting.deps, { callId: meeting.callId, state: "in_call" })).toEqual({
    ok: true,
    value: { leave: true },
  });
});

// fails if: after "stop transcribing", the meeting loses the way to send the agent out by voice (#1255)
it("still obeys '<agent>, leave' after the transcription was paused", async () => {
  const meeting = await meetingCall();
  await meeting.external("t1", "Dan", "Stop transcribing.");

  await meeting.external("t2", "Carol", "Atlas, leave.");

  expect((await meeting.calls()).map((event) => event.type)).toEqual([
    "call.transcription_paused",
    "call.ended",
    "call.nothing_to_summarize",
  ]);
});

// fails if: an external speaker's turn read the call going on before an end that took the Room's lock first, and is
// written after its `call.ended`, out of the call's summary (#1255)
it("writes no external line after an end that took the Room's lock first", async () => {
  const meeting = await meetingCall();

  const [, turn] = await holdingRoom(meeting.roomId, async () => {
    const ended = await startAndWait(1, () =>
      endCallBySystem(meeting.deps, meeting.owner, meeting.callId, "meeting_left"),
    );
    const written = await startAndWait(2, () => meeting.external("t1", "Carol", "One last thing."));
    return [ended.pending, written.pending] as const;
  });

  expect(await turn).toEqual({ ok: true, value: null });
  expect((await meeting.calls()).map((event) => event.type)).toEqual(["call.ended"]);
});

// fails if: the reply of an agent in an external meeting's call is never handed to the bridge, so it is never said in
// the meeting (#1255)
it("hands the reply of an agent in an external meeting's call to the bridge to say", async () => {
  const meeting = await meetingCall();
  const [agent] = await listCallAgents(meeting.deps.db, meeting.owner, meeting.callId);
  if (agent === undefined) throw new Error("no agent");
  await setCallAgentPresence(meeting.deps.db, meeting.owner, agent.id, "in_call", meeting.deps.clock.now());
  const heard = await meeting.external("t1", "Carol", "Atlas, when is the launch?");
  if (!heard.ok || heard.value === null) throw new Error("the line was not written");
  const turn = await takeCallTurn(meeting.deps, {
    workspaceId: meeting.owner.workspaceId,
    callId: meeting.callId,
    seq: heard.value.seq,
    mayStart: true,
  });
  if (turn.kind !== "speak") throw new Error("Atlas does not speak");
  const working = await startRunWorking(meeting.deps, meeting.owner, { runId: turn.runId });
  if (!working.ok) throw new Error(working.error.code);
  const posted = await postRunReply(meeting.deps, meeting.owner, { runId: turn.runId, text: "On Friday." });
  if (!posted.ok) throw new Error(posted.error.code);

  expect(
    await speakCallReply(meeting.deps, { workspaceId: meeting.owner.workspaceId, callId: meeting.callId, ...turn }),
  ).toEqual({ status: "handed", maxMs: expect.any(Number) });
  const taken = await takeBridgeSpeech(meeting.deps, meeting.callId, { waitMs: 0 });
  expect(taken.ok && taken.value).toMatchObject({ runId: turn.runId, text: "On Friday." });
});
