import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import { type CallMedia, CallMediaError } from "../../ports/call-media.ts";
import { fakeCallMedia } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { personIn } from "../../testing/people.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { listEvents } from "../rooms/index.ts";
import { endCall } from "./end-call.ts";
import { getActiveCall } from "./get-active-call.ts";
import { joinCall } from "./join-call.ts";
import { receiveCallMediaEvent } from "./receive-call-media-event.ts";
import { startCall } from "./start-call.ts";

const ADA = { subject: "ada", email: "ada@acme.test", name: "Ada" };
const BEA = { subject: "bea", email: "bea@acme.test", name: "Bea Lima" };

async function callInsideTheRoom() {
  const media = fakeCallMedia();
  const deps = makeTestDeps({ callMedia: media });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ADA);
  const started = await startCall(deps, owner, { roomId, agentIds: [agentId], eventId: randomUUID() });
  if (!started.ok) throw new Error(started.error.code);
  return { deps, media, owner, roomId, agentId, callId: started.value.callId };
}

// fails if: a call without a meeting link sends no room to the media server, or is written as a Meet call
it("a call without a meeting link opens a room named after it, and is a call inside the Room", async () => {
  const { deps, media, owner, roomId, agentId, callId } = await callInsideTheRoom();

  expect(media.opened).toEqual([toPublicId("call", callId)]);
  const started = (await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 })).find(
    (event) => event.type === "call.started",
  );
  expect(started?.payload).toEqual({ callId, agentIds: [agentId], platform: "livekit" });
});

// fails if: a call inside the Room starts where no media server is configured
it("without the call media, a call inside the Room is unavailable", async () => {
  const deps = makeTestDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ADA);

  const started = await startCall(deps, owner, { roomId, agentIds: [agentId], eventId: randomUUID() });

  expect(started).toEqual({ ok: false, error: { code: "calls_unavailable" } });
});

// fails if: the token admits the person under another identity, to another room, or for long
it("an active member of the Room gets a short token for the call's room, as their own user", async () => {
  const { deps, media, owner, roomId, callId } = await callInsideTheRoom();
  const bea = await memberOfRoom(deps, owner, roomId, BEA);

  const joined = await joinCall(deps, bea, { roomId });

  const room = toPublicId("call", callId);
  const identity = toPublicId("user", bea.userId);
  expect(joined).toEqual({
    ok: true,
    value: { callId, url: "wss://media.test", token: `token:${identity}@${room}`, room, userId: bea.userId },
  });
  expect(media.tokens).toEqual([{ room, identity, name: "Bea Lima", kind: "person", ttlSeconds: 300 }]);
});

// fails if: someone who is not an active member of the Room, in this workspace or another, gets into its call
it("someone outside the Room, or of another workspace, does not find the call", async () => {
  const { deps, media, owner, roomId } = await callInsideTheRoom();
  const outsider = await personIn(deps, owner.workspaceId, BEA, "member");
  // An Owner reads every Room of the workspace, but enters only the calls of the Rooms they are in.
  const otherOwner = await personIn(
    deps,
    owner.workspaceId,
    { subject: "dan", email: "dan@acme.test", name: "Dan" },
    "owner",
  );
  const { owner: stranger } = await roomWithAgent(deps, { subject: "eve", email: "eve@other.test", name: "Eve" });

  expect(await joinCall(deps, outsider.auth, { roomId })).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(await joinCall(deps, otherOwner.auth, { roomId })).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(await joinCall(deps, stranger, { roomId })).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(media.tokens).toEqual([]);
});

it("with no call in the Room there is nothing to join", async () => {
  const media = fakeCallMedia();
  const deps = makeTestDeps({ callMedia: media });
  const { owner, roomId } = await roomWithAgent(deps, ADA);

  expect(await joinCall(deps, owner, { roomId })).toEqual({ ok: false, error: { code: "no_active_call" } });
});

// fails if: the room stays open on the media server after the call ended
it("ending the call closes its room", async () => {
  const { deps, media, owner, roomId, callId } = await callInsideTheRoom();

  const ended = await endCall(deps, owner, { roomId, callId });

  expect(ended.ok).toBe(true);
  expect(media.closed).toEqual([toPublicId("call", callId)]);
});

// fails if: a call ended while its room was still opening leaves that room open on the media server
it("a call ended while its room opens gets the room closed once it opened", async () => {
  const media = fakeCallMedia();
  const steps: string[] = [];
  const opening = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const slow: CallMedia = {
    ...media,
    async openRoom(room) {
      opening.resolve();
      await released.promise;
      await media.openRoom(room);
      steps.push(`open ${room}`);
    },
    async closeRoom(room) {
      await media.closeRoom(room);
      steps.push(`close ${room}`);
    },
  };
  const deps = makeTestDeps({ callMedia: slow });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ADA);

  const starting = startCall(deps, owner, { roomId, agentIds: [agentId], eventId: randomUUID() });
  await opening.promise;
  const active = await getActiveCall(deps, owner, roomId);
  const callId = active.ok ? (active.value?.callId ?? "") : "";
  expect((await endCall(deps, owner, { roomId, callId })).ok).toBe(true);
  released.resolve();
  await starting;

  const room = toPublicId("call", callId);
  expect(steps).toEqual([`close ${room}`, `open ${room}`, `close ${room}`]);
});

// fails if: a room the media server did not close passes for closed, and ending the call again never retries it
it("a room that does not close fails the end, and ending the call again closes it", async () => {
  const media = fakeCallMedia();
  let failures = 1;
  const flaky: CallMedia = {
    ...media,
    async closeRoom(room) {
      failures -= 1;
      if (failures >= 0) throw new CallMediaError("close_room", 503);
      await media.closeRoom(room);
    },
  };
  const deps = makeTestDeps({ callMedia: flaky });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ADA);
  const started = await startCall(deps, owner, { roomId, agentIds: [agentId], eventId: randomUUID() });
  const callId = started.ok ? started.value.callId : "";

  await expect(endCall(deps, owner, { roomId, callId })).rejects.toThrow(CallMediaError);
  expect(await getActiveCall(deps, owner, roomId)).toEqual({ ok: true, value: null });
  expect((await endCall(deps, owner, { roomId, callId })).ok).toBe(true);
  expect(media.closed).toEqual([toPublicId("call", callId)]);
});

// fails if: the media server closing the room leaves the call active, or a room of no call ends something
it("the media server closing the call's room ends the call, written by the system", async () => {
  const { deps, owner, roomId, callId } = await callInsideTheRoom();
  const other = await callInsideTheRoomOf(deps);

  await receiveCallMediaEvent(deps, { kind: "room_finished", room: "call_unknown" });
  await receiveCallMediaEvent(deps, { kind: "room_finished", room: toPublicId("call", callId) });

  expect(await getActiveCall(deps, owner, roomId)).toEqual({ ok: true, value: null });
  const ended = (await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 })).find(
    (event) => event.type === "call.ended",
  );
  expect(ended?.author).toEqual({ type: "system" });
  const stillActive = await getActiveCall(deps, other.owner, other.roomId);
  expect(stillActive.ok && stillActive.value?.callId).toBe(other.callId);
});

// fails if: who entered and left the call is not logged, or anything but ids is
it("logs who entered and left the call, by id only", async () => {
  const { deps, callId } = await callInsideTheRoom();
  const room = toPublicId("call", callId);

  await receiveCallMediaEvent(deps, { kind: "participant_joined", room, identity: "user_ada" });
  await receiveCallMediaEvent(deps, { kind: "participant_left", room, identity: "user_ada" });

  const lines = deps.logger.lines.filter((line) => String(line.msg).startsWith("call participant"));
  expect(lines.map(({ msg, callId: id, participant }) => ({ msg, id, participant }))).toEqual([
    { msg: "call participant joined", id: room, participant: "user_ada" },
    { msg: "call participant left", id: room, participant: "user_ada" },
  ]);
});

/** A second workspace with its own call inside its Room, on the same dependencies. */
async function callInsideTheRoomOf(deps: ReturnType<typeof makeTestDeps>) {
  const { owner, roomId, agentId } = await roomWithAgent(deps, {
    subject: "cid",
    email: "cid@other.test",
    name: "Cid",
  });
  const started = await startCall(deps, owner, { roomId, agentIds: [agentId], eventId: randomUUID() });
  if (!started.ok) throw new Error(started.error.code);
  return { owner, roomId, callId: started.value.callId };
}

// fails if: the call in progress does not say which people are in it, says an agent or the meeting is a person, or
// shows it to someone of another workspace (#1294)
it("the call in progress lists the people the media server has in its room, to the Room's readers only", async () => {
  const { deps, media, owner, roomId, agentId, callId } = await callInsideTheRoom();
  const bea = await memberOfRoom(deps, owner, roomId, BEA);
  const other = await callInsideTheRoomOf(deps);
  media.participants.set(toPublicId("call", callId), [
    toPublicId("user", bea.userId),
    toPublicId("agent", agentId),
    "meeting_0199e5c2-7f3a-7b4c-8d5e-000000000001",
  ]);

  const active = await getActiveCall(deps, owner, roomId);
  expect(active.ok && active.value?.people).toEqual([bea.userId]);
  expect(await getActiveCall(deps, other.owner, roomId)).toEqual({ ok: false, error: { code: "room_not_found" } });
  const theirs = await getActiveCall(deps, other.owner, other.roomId);
  expect(theirs.ok && theirs.value?.people).toEqual([]);
});

// fails if: a media server that does not list its room fails the reading of the call, or a name reaches the log
it("a media server that does not list the room leaves the call without people, and logs no name", async () => {
  const { deps, media, owner, roomId, callId } = await callInsideTheRoom();
  media.failList = true;

  const active = await getActiveCall(deps, owner, roomId);

  expect(active.ok && active.value?.people).toEqual([]);
  const line = deps.logger.lines.find((each) => each.msg === "call participants not read");
  expect(line?.callId).toBe(toPublicId("call", callId));
  expect(JSON.stringify(deps.logger.lines)).not.toContain(ADA.name);
});
