import {
  ActiveCallResponse,
  CallResponse,
  CallUsageResponse,
  fromPublicId,
  MeetingGatewayClaimResponse,
  MeetingGatewayStateResponse,
  Problem,
  RoomEventsResponse,
  toPublicId,
} from "@agora/contracts";
import { listCallUsageEvents, listRoomEvents, queuedMeetingGateway } from "@agora/domain";
import { fakeCallMedia, makeTestDeps, roomWithAgent, signIn } from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #1243 (ADR-0144): the meeting gateway on the API's internal routes: a free replica takes a meeting waiting for it,
// and tells where it is in it; a refusal, a failure or its leaving ends the call, and the Room sees why.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

const GATEWAY_TOKEN = "a-meeting-gateway-token-of-32-chars-at-least";
const gateway = { authorization: `Bearer ${GATEWAY_TOKEN}` };
const gatewayJson = { ...gateway, "content-type": "application/json" };
const MEET = "https://meet.google.com/abc-defg-hij";

function gatewayDeps(token: string | null = GATEWAY_TOKEN) {
  const base = makeTestDeps({ callMedia: fakeCallMedia(), ...(token !== null && { meetingGatewayToken: token }) });
  const deps = { ...base, meetingGateway: queuedMeetingGateway(base) };
  return { deps, app: createApp(deps) };
}

/** `account`'s Room with Atlas, taken to a Google Meet through the route. */
async function meetingOf(
  deps: ReturnType<typeof gatewayDeps>["deps"],
  app: ReturnType<typeof createApp>,
  account: Parameters<typeof roomWithAgent>[1],
) {
  const mine = await roomWithAgent(deps, account);
  const headers = Object.fromEntries(new Headers(await signIn(deps, "google", account)));
  const room = toPublicId("room", mine.roomId);
  const started = await expectJson(
    await app.request(`/rooms/${room}/calls`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({
        eventId: crypto.randomUUID(),
        meetingUrl: MEET,
        agentIds: [toPublicId("agent", mine.agentId)],
      }),
    }),
    201,
    CallResponse,
  );
  return { headers, room, callId: started.callId, owner: mine.owner, roomId: mine.roomId };
}

const claim = (app: ReturnType<typeof createApp>) =>
  app.request("/internal/meeting-gateway/meetings/claim", { method: "POST", headers: gateway });

const report = (app: ReturnType<typeof createApp>, callId: string, state: string) =>
  app.request(`/internal/meeting-gateway/calls/${callId}/state`, {
    method: "POST",
    headers: gatewayJson,
    body: JSON.stringify({ state }),
  });

// fails if: the gateway misses a meeting waiting, takes one twice, or goes there as someone other than the agent
it("gives a free gateway the meeting once, with the agent's name, the notice and a token as meeting_<call>", async () => {
  const { deps, app } = gatewayDeps();
  const { callId } = await meetingOf(deps, app, ada);

  const claimed = await expectJson(await claim(app), 200, MeetingGatewayClaimResponse);
  expect(claimed).toEqual({
    callId,
    meetingUrl: MEET,
    name: "Atlas (Ágora IA)",
    notice:
      `Hi, I'm Atlas, an AI assistant from Ágora. I'm transcribing this meeting into the Room "General" in Ágora. ` +
      `To have me leave, write "leave" in this chat or remove me from the meeting.`,
    livekit: {
      url: "wss://media.test",
      room: callId,
      token: `token:meeting_${fromPublicId("call", callId)}@${callId}`,
    },
  });
  expect((await claim(app)).status).toBe(204);
});

// fails if: a refusal leaves the call going on, ends it without saying why, or reaches another workspace's call
it("a refusal ends only that call, and the Room reads why; the other workspace's call goes on", async () => {
  const { deps, app } = gatewayDeps();
  const mine = await meetingOf(deps, app, ada);
  const theirs = await meetingOf(deps, app, zed);
  const first = await expectJson(await claim(app), 200, MeetingGatewayClaimResponse);
  const second = await expectJson(await claim(app), 200, MeetingGatewayClaimResponse);
  expect(new Set([first.callId, second.callId])).toEqual(new Set([mine.callId, theirs.callId]));

  expect(await expectJson(await report(app, mine.callId, "lobby"), 200, MeetingGatewayStateResponse)).toEqual({
    leave: false,
  });
  expect(await expectJson(await report(app, mine.callId, "denied"), 200, MeetingGatewayStateResponse)).toEqual({
    leave: true,
  });

  const events = await expectJson(
    await app.request(`/rooms/${mine.room}/events?after=0`, { headers: mine.headers }),
    200,
    RoomEventsResponse,
  );
  const ended = events.events.find((event) => event.type === "call.ended");
  expect(ended?.author).toEqual({ type: "system" });
  // ADR-0144: the reason stays in the Room's log, and out of the API until every web bundle reads it.
  expect(ended?.payload).toEqual({ callId: mine.callId });
  const logged = await listRoomEvents(deps, mine.owner, { roomId: mine.roomId, after: 0, limit: 100 });
  if (!logged.ok) throw new Error(logged.error.code);
  expect(logged.value.events.find((event) => event.type === "call.ended")?.payload).toEqual({
    callId: fromPublicId("call", mine.callId),
    reason: "meeting_denied",
  });
  const active = await expectJson(
    await app.request(`/rooms/${theirs.room}/calls/active`, { headers: theirs.headers }),
    200,
    ActiveCallResponse,
  );
  expect(active.call?.callId).toBe(theirs.callId);
  expect(await expectJson(await report(app, theirs.callId, "in_call"), 200, MeetingGatewayStateResponse)).toEqual({
    leave: false,
  });
});

// fails if: a gateway in a meeting whose call a person ended is never told to leave
it("tells the gateway to leave once a person ends the call", async () => {
  const { deps, app } = gatewayDeps();
  const { headers, room, callId } = await meetingOf(deps, app, ada);
  await expectJson(await claim(app), 200, MeetingGatewayClaimResponse);
  expect(await expectJson(await report(app, callId, "in_call"), 200, MeetingGatewayStateResponse)).toEqual({
    leave: false,
  });

  expect((await app.request(`/rooms/${room}/calls/${callId}`, { method: "DELETE", headers })).ok).toBe(true);

  expect(await expectJson(await report(app, callId, "in_call"), 200, MeetingGatewayStateResponse)).toEqual({
    leave: true,
  });
});

// fails if: a meeting that ended before any gateway took it is still handed out
it("does not hand out a meeting whose call ended before a gateway took it", async () => {
  const { deps, app } = gatewayDeps();
  const { headers, room, callId } = await meetingOf(deps, app, ada);
  expect((await app.request(`/rooms/${room}/calls/${callId}`, { method: "DELETE", headers })).ok).toBe(true);

  expect((await claim(app)).status).toBe(204);
});

// fails if: the gateway reports on a call it never took, or the routes answer without its token or configuration
it("answers 404 for a call the gateway did not take, 401 without its token, 404 when not configured", async () => {
  const { deps, app } = gatewayDeps();
  const { callId } = await meetingOf(deps, app, ada);
  const unknown = await expectJson(await report(app, callId, "in_call"), 404, Problem);
  expect(unknown.code).toBe("not_found");

  for (const authorization of [undefined, "Bearer wrong-token-wrong-token-wrong-token", GATEWAY_TOKEN]) {
    const res = await app.request("/internal/meeting-gateway/meetings/claim", {
      method: "POST",
      headers: authorization === undefined ? {} : { authorization },
    });
    expect(res.status).toBe(401);
  }

  const off = gatewayDeps(null);
  const refused = await expectJson(
    await off.app.request("/internal/meeting-gateway/meetings/claim", { method: "POST", headers: gateway }),
    404,
    Problem,
  );
  expect(refused.code).toBe("not_found");
});

// fails if: the gateway's minutes in the meeting are not written once each, or are taken without its token
it("takes the gateway's minutes in the meeting once each, only with its token", async () => {
  const { deps, app } = gatewayDeps();
  const { callId, owner } = await meetingOf(deps, app, ada);
  await expectJson(await claim(app), 200, MeetingGatewayClaimResponse);
  const path = `/internal/meeting-gateway/calls/${callId}/usage`;
  const body = JSON.stringify({ windows: [{ windowStart: "2026-11-24T10:00:00.000Z", ms: 60_000 }] });

  expect(
    (await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body })).status,
  ).toBe(401);
  for (let sent = 0; sent < 2; sent += 1) {
    const res = await app.request(path, { method: "POST", headers: gatewayJson, body });
    expect(await expectJson(res, 200, CallUsageResponse)).toEqual({ leave: false });
  }

  const id = fromPublicId("call", callId) ?? "";
  expect((await listCallUsageEvents(deps, owner, { callId: id })).map((one) => [one.source, one.costMicroUsd])).toEqual(
    [["meeting", 2_000]],
  );
});
