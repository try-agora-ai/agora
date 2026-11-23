import { randomUUID } from "node:crypto";
import { toPublicId } from "@agora/contracts";
import { expect, it } from "vitest";
import type { MeetingGateway } from "../../ports/meeting-gateway.ts";
import { fakeCallMedia, fakeMeetingGateway } from "../../testing/calls.ts";
import { makeTestDeps } from "../../testing/deps.ts";
import { memberOfRoom, roomWithAgent } from "../../testing/runs.ts";
import { getRoom, listEvents } from "../rooms/index.ts";
import { endCall } from "./end-call.ts";
import { getActiveCall } from "./get-active-call.ts";
import { startCall } from "./start-call.ts";

// #1230 (ADR-0143): a call in an external meeting, through the meeting gateway, which carries the meeting's audio
// into the call's room of the call media.

const ADA = { subject: "ada", email: "ada@acme.test", name: "Ada" };
const BEA = { subject: "bea", email: "bea@acme.test", name: "Bea" };
const ZOOM = "https://us06web.zoom.us/j/81234567890?pwd=abc123";

function meetingDeps(options: { failAttend?: boolean } = {}) {
  const media = fakeCallMedia();
  const gateway = fakeMeetingGateway(options);
  return { deps: makeTestDeps({ callMedia: media, meetingGateway: gateway }), media, gateway };
}

// fails if: only an admin brings an agent to a meeting, or the gateway is not sent there with the call's room
it("a member who is not an admin brings an agent to a Zoom meeting, and the gateway attends it in the call's room", async () => {
  const { deps, media, gateway } = meetingDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ADA);
  const bea = await memberOfRoom(deps, owner, roomId, BEA);

  const started = await startCall(deps, bea, { roomId, meetingUrl: ZOOM, agentIds: [agentId], eventId: randomUUID() });

  if (!started.ok) throw new Error(started.error.code);
  const callId = started.value.callId;
  const room = toPublicId("call", callId);
  expect(media.opened).toEqual([room]);
  expect(gateway.attended).toEqual([
    {
      callId,
      meetingUrl: ZOOM,
      agentNames: ["Atlas"],
      livekit: { url: "wss://media.test", room, token: `token:meeting_${callId}@${room}` },
    },
  ]);
  const event = (await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 })).find(
    (one) => one.type === "call.started",
  );
  expect(event?.payload).toEqual({ callId, agentIds: [agentId], platform: "zoom" });
  expect(event?.author).toEqual({ type: "user", id: bea.userId });
});

// fails if: a meeting link is taken where no meeting gateway is configured
it("without the meeting gateway, a call in a meeting is unavailable", async () => {
  const deps = makeTestDeps({ callMedia: fakeCallMedia() });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ADA);

  const started = await startCall(deps, owner, {
    roomId,
    meetingUrl: "https://meet.google.com/abc-defg-hij",
    agentIds: [agentId],
    eventId: randomUUID(),
  });

  expect(started).toEqual({ ok: false, error: { code: "calls_unavailable" } });
});

// fails if: someone of another workspace brings an agent to a meeting from a Room that is not theirs
it("a Room of another workspace is not found, and nothing is sent to the meeting", async () => {
  const { deps, gateway, media } = meetingDeps();
  const first = await roomWithAgent(deps, ADA);
  const other = await roomWithAgent(deps, { subject: "cid", email: "cid@other.test", name: "Cid" });

  const outsider = await startCall(deps, other.owner, {
    roomId: first.roomId,
    meetingUrl: ZOOM,
    agentIds: [first.agentId],
    eventId: randomUUID(),
  });

  expect(outsider).toEqual({ ok: false, error: { code: "room_not_found" } });
  expect(gateway.attended).toEqual([]);
  expect(media.opened).toEqual([]);
  expect(await getActiveCall(deps, first.owner, first.roomId)).toEqual({ ok: true, value: null });
});

// fails if: a call whose gateway did not take it stays active, or its room stays open
it("a meeting the gateway does not take ends the call, written by the system, and closes its room", async () => {
  const { deps, media } = meetingDeps({ failAttend: true });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ADA);

  const started = await startCall(deps, owner, {
    roomId,
    meetingUrl: ZOOM,
    agentIds: [agentId],
    eventId: randomUUID(),
  });

  expect(started).toEqual({ ok: false, error: { code: "calls_unavailable" } });
  const events = await listEvents(deps.db, owner, { roomId, after: 0, limit: 100 });
  expect(events.filter((one) => one.type.startsWith("call.")).map((one) => [one.type, one.author.type])).toEqual([
    ["call.started", "user"],
    ["call.ended", "system"],
    // #1278: no one spoke in it.
    ["call.nothing_to_summarize", "system"],
  ]);
  expect(media.closed).toEqual(media.opened);
  expect(await getActiveCall(deps, owner, roomId)).toEqual({ ok: true, value: null });
});

// fails if: ending a call in a meeting leaves the agents there, or its room open
it("ending a call in a meeting takes the gateway out of it and closes the call's room", async () => {
  const { deps, media, gateway } = meetingDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ADA);
  const started = await startCall(deps, owner, {
    roomId,
    meetingUrl: "https://teams.live.com/meet/9876543210123?p=abc",
    agentIds: [agentId],
    eventId: randomUUID(),
  });
  if (!started.ok) throw new Error(started.error.code);

  const ended = await endCall(deps, owner, { roomId, callId: started.value.callId });

  expect(ended.ok).toBe(true);
  expect(gateway.left).toEqual([started.value.callId]);
  expect(media.closed).toEqual([toPublicId("call", started.value.callId)]);
});

// fails if: a call ended while the gateway was being sent leaves the gateway in the meeting, or its room open
it("a call in a meeting ended while the gateway is being sent gets the gateway out once it attended", async () => {
  const media = fakeCallMedia();
  const gateway = fakeMeetingGateway();
  const steps: string[] = [];
  const attending = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const slow: MeetingGateway = {
    ...gateway,
    async attend(input) {
      attending.resolve();
      await released.promise;
      await gateway.attend(input);
      steps.push("attend");
    },
    async leave(callId) {
      await gateway.leave(callId);
      steps.push("leave");
    },
  };
  const deps = makeTestDeps({ callMedia: media, meetingGateway: slow });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ADA);

  const starting = startCall(deps, owner, { roomId, meetingUrl: ZOOM, agentIds: [agentId], eventId: randomUUID() });
  await attending.promise;
  const active = await getActiveCall(deps, owner, roomId);
  const callId = active.ok ? (active.value?.callId ?? "") : "";
  expect((await endCall(deps, owner, { roomId, callId })).ok).toBe(true);
  released.resolve();
  await starting;

  expect(steps).toEqual(["leave", "attend", "leave"]);
  expect(media.closed.at(-1)).toBe(toPublicId("call", callId));
});

// fails if: a gateway that did not leave passes for gone, and ending the call again never asks it again
it("a gateway that does not leave fails the end, and ending the call again takes it out", async () => {
  const media = fakeCallMedia();
  const gateway = fakeMeetingGateway();
  let failures = 1;
  const flaky: MeetingGateway = {
    ...gateway,
    async leave(callId) {
      failures -= 1;
      if (failures >= 0) throw new Error("The meeting gateway is down");
      await gateway.leave(callId);
    },
  };
  const deps = makeTestDeps({ callMedia: media, meetingGateway: flaky });
  const { owner, roomId, agentId } = await roomWithAgent(deps, ADA);
  const started = await startCall(deps, owner, {
    roomId,
    meetingUrl: ZOOM,
    agentIds: [agentId],
    eventId: randomUUID(),
  });
  const callId = started.ok ? started.value.callId : "";

  await expect(endCall(deps, owner, { roomId, callId })).rejects.toThrow("The meeting gateway is down");
  expect(await getActiveCall(deps, owner, roomId)).toEqual({ ok: true, value: null });
  expect((await endCall(deps, owner, { roomId, callId })).ok).toBe(true);
  expect(gateway.left).toEqual([callId]);
});

// fails if: the Room's call does not carry where the gateway is in the meeting, or a gateway that does not answer
// breaks the reading of the call
it("the call in progress carries its platform and where the gateway is in it, never the link; a silent gateway leaves it null", async () => {
  const { deps } = meetingDeps();
  const { owner, roomId, agentId } = await roomWithAgent(deps, ADA);
  const started = await startCall(deps, owner, {
    roomId,
    meetingUrl: ZOOM,
    agentIds: [agentId],
    eventId: randomUUID(),
  });
  if (!started.ok) throw new Error(started.error.code);

  const active = await getActiveCall(deps, owner, roomId);

  expect(active.ok && active.value).toMatchObject({ platform: "zoom", meetingState: "joining" });
  // ADR-0143: the link, with any passcode in it, stays in the call's table and the request to the gateway.
  expect(JSON.stringify(active)).not.toContain("81234567890");
  const down: MeetingGateway = {
    ...fakeMeetingGateway(),
    state: async () => {
      throw new Error("The meeting gateway is down");
    },
  };
  const silent = await getActiveCall({ ...deps, meetingGateway: down }, owner, roomId);
  expect(silent.ok && silent.value).toMatchObject({ platform: "zoom", meetingState: null });
});

// fails if: the Room offers "Bring agent to meeting" where the meeting gateway is not configured
it("the Room lets a member bring an agent to a meeting only where the meeting gateway is configured", async () => {
  const { deps } = meetingDeps();
  const { owner, roomId } = await roomWithAgent(deps, ADA);
  const bea = await memberOfRoom(deps, owner, roomId, BEA);

  const withGateway = await getRoom(deps, bea, roomId);
  const { meetingGateway: _, ...withoutTheGateway } = deps;
  const withoutGateway = await getRoom(withoutTheGateway, bea, roomId);

  expect(withGateway.ok && withGateway.value.canBringAgentToMeeting).toBe(true);
  expect(withoutGateway.ok && withoutGateway.value.canBringAgentToMeeting).toBe(false);
});
