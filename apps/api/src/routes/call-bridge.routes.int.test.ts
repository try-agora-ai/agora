import {
  ActiveCallResponse,
  BridgeCallsResponse,
  BridgeJoinResponse,
  BridgeSpeechResponse,
  BridgeUtteranceResponse,
  CallResponse,
  CallUsageResponse,
  fromPublicId,
  Problem,
  RoomCallResponse,
  RoomEventsResponse,
  toPublicId,
} from "@agora/contracts";
import {
  listCallUsageEvents,
  postRunReply,
  queuedMeetingGateway,
  speakCallReply,
  startRunWorking,
  takeCallTurn,
} from "@agora/domain";
import {
  FAKE_CALL_MEDIA_SIGNATURE,
  fakeCallMedia,
  makeTestDeps,
  memberOfRoom,
  personIn,
  recordingCallSessions,
  roomWithAgent,
  signIn,
} from "@agora/domain/testing";
import { expect, it } from "vitest";
import { createApp } from "../app.ts";
import { expectJson } from "../testing/expect-json.ts";

// #1216 (ADR-0140): the call's voice bridge on the API's internal routes: which calls to be in, a token for each agent,
// each person's turn written to the Room, and the agents' presence from the media server's webhooks.

const ada = { subject: "google-ada", email: "ada@acme.test", name: "Ada" };
const bob = { subject: "google-bob", email: "bob@acme.test", name: "Bob" };
const cid = { subject: "google-cid", email: "cid@acme.test", name: "Cid" };
const zed = { subject: "google-zed", email: "zed@globex.test", name: "Zed" };

const BRIDGE_TOKEN = "a-call-bridge-token-of-32-chars-at-least";
const bridge = { authorization: `Bearer ${BRIDGE_TOKEN}` };
const bridgeJson = { ...bridge, "content-type": "application/json" };

/** Ada's Room, with Bob in it, and a call inside it with its agent, started through the route. */
async function roomInACall() {
  const media = fakeCallMedia();
  const recorded = recordingCallSessions();
  const deps = makeTestDeps({
    callMedia: media,
    callBridgeToken: BRIDGE_TOKEN,
    calls: { sessions: recorded.sessions },
  });
  const app = createApp(deps);
  const mine = await roomWithAgent(deps, ada);
  const bobAuth = await memberOfRoom(deps, mine.owner, mine.roomId, bob);
  const headers = await signIn(deps, "google", ada);
  const room = toPublicId("room", mine.roomId);
  const started = await expectJson(
    await app.request(`/rooms/${room}/calls`, {
      method: "POST",
      headers: { ...Object.fromEntries(new Headers(headers)), "content-type": "application/json" },
      body: JSON.stringify({ eventId: crypto.randomUUID(), agentIds: [toPublicId("agent", mine.agentId)] }),
    }),
    201,
    CallResponse,
  );
  return { deps, app, media, mine, bobAuth, headers, room, callId: started.callId, told: recorded.told };
}

const utterance = (speaker: string, key: string, text: string) => ({
  method: "POST",
  headers: bridgeJson,
  body: JSON.stringify({ speaker, key, text, durationMs: 1200 }),
});

// fails if: the bridge misses a call going on, sees one that ended, or an agent's token is not its own
it("lists the calls going on and gives the bridge a token for each agent, as the agent", async () => {
  const { app, media, mine, callId } = await roomInACall();

  const listed = await expectJson(
    await app.request("/internal/call-bridge/calls", { headers: bridge }),
    200,
    BridgeCallsResponse,
  );
  expect(listed).toEqual({ calls: [{ callId }] });

  const joined = await expectJson(
    await app.request(`/internal/call-bridge/calls/${callId}/join`, { method: "POST", headers: bridge }),
    200,
    BridgeJoinResponse,
  );
  const agentId = toPublicId("agent", mine.agentId);
  expect(joined).toEqual({
    callId,
    url: "wss://media.test",
    room: callId,
    agents: [{ agentId, name: "Atlas", token: `token:${agentId}@${callId}` }],
  });
  expect(media.tokens).toEqual([{ room: callId, identity: agentId, name: "Atlas", kind: "agent", ttlSeconds: 300 }]);
});

// fails if: a call that ended is still listed, or the bridge gets a token for it
it("forgets a call that ended", async () => {
  const { app, headers, room, callId } = await roomInACall();
  expect((await app.request(`/rooms/${room}/calls/${callId}`, { method: "DELETE", headers })).ok).toBe(true);

  const listed = await expectJson(
    await app.request("/internal/call-bridge/calls", { headers: bridge }),
    200,
    BridgeCallsResponse,
  );
  expect(listed.calls).toEqual([]);
  const refused = await expectJson(
    await app.request(`/internal/call-bridge/calls/${callId}/join`, { method: "POST", headers: bridge }),
    404,
    Problem,
  );
  expect(refused.code).toBe("not_found");
});

// fails if: the internal routes answer without the bridge's own token, or exist without one configured
it("answers 401 without the bridge's token, and 404 when the bridge is not configured", async () => {
  const { app, callId } = await roomInACall();
  for (const authorization of [undefined, "Bearer wrong-token-wrong-token-wrong-token", BRIDGE_TOKEN]) {
    const refused = await app.request("/internal/call-bridge/calls", {
      headers: authorization === undefined ? {} : { authorization },
    });
    expect(refused.status).toBe(401);
  }
  const refusedJoin = await app.request(`/internal/call-bridge/calls/${callId}/join`, { method: "POST" });
  expect(refusedJoin.status).toBe(401);

  const off = createApp(makeTestDeps({ callMedia: fakeCallMedia() }));
  const missing = await expectJson(await off.request("/internal/call-bridge/calls", { headers: bridge }), 404, Problem);
  expect(missing.code).toBe("not_found");
});

// fails if: a turn is written under another person, by a guessed name, twice when sent again, or not at all
it("writes each person's turn to the Room as theirs, once", async () => {
  const { app, mine, bobAuth, headers, room, callId } = await roomInACall();
  const adaId = toPublicId("user", mine.owner.userId);
  const bobId = toPublicId("user", bobAuth.userId);

  const first = await expectJson(
    await app.request(`/internal/call-bridge/calls/${callId}/utterances`, utterance(adaId, "t1", "Shall we start?")),
    201,
    BridgeUtteranceResponse,
  );
  const second = await expectJson(
    await app.request(`/internal/call-bridge/calls/${callId}/utterances`, utterance(bobId, "t2", "Yes, go ahead.")),
    201,
    BridgeUtteranceResponse,
  );
  const again = await expectJson(
    await app.request(`/internal/call-bridge/calls/${callId}/utterances`, utterance(adaId, "t1", "Shall we start?")),
    201,
    BridgeUtteranceResponse,
  );
  expect(again.seq).toBe(first.seq);
  expect(second.seq).toBe((first.seq ?? 0) + 1);

  const read = await expectJson(
    await app.request(`/rooms/${room}/calls/${callId}`, { headers }),
    200,
    RoomCallResponse,
  );
  expect(read.transcript.map(({ speaker, text }) => ({ speaker, text }))).toEqual([
    { speaker: { name: "Ada", userId: adaId }, text: "Shall we start?" },
    { speaker: { name: "Bob", userId: bobId }, text: "Yes, go ahead." },
  ]);
});

// fails if: someone outside the Room, in the workspace or another one, or an agent, gets a line into the Room
it("writes nothing for who is not an active member of the Room, nor for an agent", async () => {
  const { deps, app, mine, headers, room, callId } = await roomInACall();
  const outsideRoom = await personIn(deps, mine.owner.workspaceId, cid, "member");
  const otherWorkspace = await roomWithAgent(deps, zed);

  for (const userId of [outsideRoom.auth.userId, otherWorkspace.owner.userId]) {
    const dropped = await expectJson(
      await app.request(
        `/internal/call-bridge/calls/${callId}/utterances`,
        utterance(toPublicId("user", userId), `t-${userId}`, "Can you hear me?"),
      ),
      201,
      BridgeUtteranceResponse,
    );
    expect(dropped.seq).toBeNull();
  }
  const agent = await app.request(
    `/internal/call-bridge/calls/${callId}/utterances`,
    utterance(toPublicId("agent", mine.agentId), "t-agent", "I am the agent."),
  );
  expect(agent.status).toBe(400);

  const read = await expectJson(
    await app.request(`/rooms/${room}/calls/${callId}`, { headers }),
    200,
    RoomCallResponse,
  );
  expect(read.transcript).toEqual([]);
});

// fails if: a turn reaches the Room after its call ended
it("answers 404 to a turn of a call that ended", async () => {
  const { app, mine, headers, room, callId } = await roomInACall();
  expect((await app.request(`/rooms/${room}/calls/${callId}`, { method: "DELETE", headers })).ok).toBe(true);

  const refused = await expectJson(
    await app.request(
      `/internal/call-bridge/calls/${callId}/utterances`,
      utterance(toPublicId("user", mine.owner.userId), "late", "One more thing."),
    ),
    404,
    Problem,
  );
  expect(refused.code).toBe("not_found");
});

// fails if: an agent the media server sees enter or leave keeps its old state, or its leaving ends the people's call
it("marks an agent in the call when it enters, out when it leaves, and the call goes on", async () => {
  const { app, mine, headers, room, callId } = await roomInACall();
  const identity = toPublicId("agent", mine.agentId);
  const webhook = (kind: string) =>
    app.request("/internal/call-media/webhooks", {
      method: "POST",
      headers: { authorization: FAKE_CALL_MEDIA_SIGNATURE },
      body: JSON.stringify({ kind, room: callId, identity }),
    });
  const agentState = async () =>
    (await expectJson(await app.request(`/rooms/${room}/calls/active`, { headers }), 200, ActiveCallResponse)).call
      ?.agents[0]?.state;

  expect(await agentState()).toBe("joining");
  expect((await webhook("participant_joined")).status).toBe(204);
  expect(await agentState()).toBe("in_call");
  expect((await webhook("participant_left")).status).toBe(204);
  expect(await agentState()).toBe("left");
  // The bridge brings it back after a fall.
  expect((await webhook("participant_joined")).status).toBe(204);
  expect(await agentState()).toBe("in_call");
});

// fails if: the call's workflow is not told of a person's line, the bridge does not get the reply to say (or gets it
// twice), or the end of the reply does not reach the workflow (#1217)
it("tells the workflow each line, hands the bridge the reply to say once, and passes on its end", async () => {
  const { app, deps, mine, callId, told } = await roomInACall();
  await app.request("/internal/call-media/webhooks", {
    method: "POST",
    headers: { authorization: FAKE_CALL_MEDIA_SIGNATURE },
    body: JSON.stringify({ kind: "participant_joined", room: callId, identity: toPublicId("agent", mine.agentId) }),
  });
  const written = await expectJson(
    await app.request(
      `/internal/call-bridge/calls/${callId}/utterances`,
      utterance(toPublicId("user", mine.owner.userId), "ada-1", "Atlas, what is the deadline?"),
    ),
    201,
    BridgeUtteranceResponse,
  );
  const call = fromPublicId("call", callId) ?? "";
  expect(told.filter((one) => one.kind === "line")).toEqual([{ kind: "line", callId: call, seq: written.seq }]);
  expect((await app.request(`/internal/call-bridge/calls/${callId}/speech?waitMs=0`, { headers: bridge })).status).toBe(
    204,
  );

  // The workflow's steps: the gate lets Atlas answer, its run replies, and the reply is handed to the bridge.
  const start = { workspaceId: mine.owner.workspaceId, callId: call };
  const turn = await takeCallTurn(deps, { ...start, seq: written.seq ?? 0, mayStart: true });
  if (turn.kind !== "speak") throw new Error("Atlas does not answer");
  await startRunWorking(deps, mine.owner, { runId: turn.runId });
  await postRunReply(deps, mine.owner, { runId: turn.runId, text: "It is **Friday**." });
  expect(await speakCallReply(deps, { ...start, ...turn })).toMatchObject({ status: "handed" });

  const speech = await expectJson(
    await app.request(`/internal/call-bridge/calls/${callId}/speech?waitMs=0`, { headers: bridge }),
    200,
    BridgeSpeechResponse,
  );
  const runId = toPublicId("run", turn.runId);
  expect(speech).toMatchObject({ runId, agentId: toPublicId("agent", mine.agentId), text: "It is Friday." });
  expect((await app.request(`/internal/call-bridge/calls/${callId}/speech?waitMs=0`, { headers: bridge })).status).toBe(
    204,
  );

  const ended = await app.request(`/internal/call-bridge/calls/${callId}/speech/${runId}/ended`, {
    method: "POST",
    headers: bridgeJson,
    body: JSON.stringify({ outcome: "interrupted" }),
  });
  expect(ended.status).toBe(204);
  expect(told.at(-1)).toEqual({ kind: "speech_ended", callId: call, runId: turn.runId });
});

// fails if: the speech routes answer without the bridge's token, or tell what a call that ended had to say
it("refuses the speech routes without the bridge's token, and answers 404 for a call that ended", async () => {
  const { app, headers, room, callId } = await roomInACall();
  const runId = toPublicId("run", "019a0000-0000-7000-8000-000000000001");
  const ask = (auth: Record<string, string>) =>
    app.request(`/internal/call-bridge/calls/${callId}/speech?waitMs=0`, { headers: auth });
  const end = (auth: Record<string, string>) =>
    app.request(`/internal/call-bridge/calls/${callId}/speech/${runId}/ended`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ outcome: "spoken" }),
    });

  await expectJson(await ask({ authorization: "Bearer wrong" }), 401, Problem);
  await expectJson(await end({}), 401, Problem);

  expect((await app.request(`/rooms/${room}/calls/${callId}`, { method: "DELETE", headers })).ok).toBe(true);
  await expectJson(await ask(bridge), 404, Problem);
  await expectJson(await end(bridge), 404, Problem);
});

const MEET = "https://meet.google.com/abc-defg-hij";
const GATEWAY_TOKEN = "a-meeting-gateway-token-of-32-chars-at-least";

/** #1255: `account`'s Room with its agent taken to a Google Meet through the route, the gateway in the meeting. */
async function meetingOf(deps: ReturnType<typeof meetingDeps>, account: typeof ada) {
  const app = createApp(deps);
  const mine = await roomWithAgent(deps, account);
  const headers = await signIn(deps, "google", account);
  const room = toPublicId("room", mine.roomId);
  const started = await expectJson(
    await app.request(`/rooms/${room}/calls`, {
      method: "POST",
      headers: { ...Object.fromEntries(new Headers(headers)), "content-type": "application/json" },
      body: JSON.stringify({
        eventId: crypto.randomUUID(),
        meetingUrl: MEET,
        agentIds: [toPublicId("agent", mine.agentId)],
      }),
    }),
    201,
    CallResponse,
  );
  const gateway = { authorization: `Bearer ${GATEWAY_TOKEN}` };
  expect((await app.request("/internal/meeting-gateway/meetings/claim", { method: "POST", headers: gateway })).ok).toBe(
    true,
  );
  const reported = await app.request(`/internal/meeting-gateway/calls/${started.callId}/state`, {
    method: "POST",
    headers: { ...gateway, "content-type": "application/json" },
    body: JSON.stringify({ state: "in_call" }),
  });
  expect(reported.status).toBe(200);
  return { mine, headers, room, callId: started.callId };
}

function meetingDeps() {
  const base = makeTestDeps({
    callMedia: fakeCallMedia(),
    callBridgeToken: BRIDGE_TOKEN,
    meetingGatewayToken: GATEWAY_TOKEN,
  });
  return { ...base, meetingGateway: queuedMeetingGateway(base) };
}

// fails if: the bridge is not in an external meeting's call, an external speaker's line reaches another workspace's
// Room or is not written by the name the meeting showed, or the Room does not read that the transcription paused
it("hears an external meeting: each workspace's line in its own Room, by the name shown, and its pause", async () => {
  const deps = meetingDeps();
  const app = createApp(deps);
  const mine = await meetingOf(deps, ada);
  const theirs = await meetingOf(deps, zed);

  const calls = await expectJson(
    await app.request("/internal/call-bridge/calls", { headers: bridge }),
    200,
    BridgeCallsResponse,
  );
  expect(new Set(calls.calls.map((one) => one.callId))).toEqual(new Set([mine.callId, theirs.callId]));
  const joined = await expectJson(
    await app.request(`/internal/call-bridge/calls/${mine.callId}/join`, { method: "POST", headers: bridge }),
    200,
    BridgeJoinResponse,
  );
  expect(joined.agents.map((one) => one.agentId)).toEqual([toPublicId("agent", mine.mine.agentId)]);

  const say = (callId: string, key: string, name: string | null, text: string) =>
    app.request(`/internal/call-bridge/calls/${callId}/utterances`, {
      method: "POST",
      headers: bridgeJson,
      body: JSON.stringify({ speaker: { name }, key, text, durationMs: 800 }),
    });
  expect(
    (await expectJson(await say(mine.callId, "t1", "Carol", "Hi all."), 201, BridgeUtteranceResponse)).seq,
  ).not.toBe(null);
  await expectJson(await say(mine.callId, "t2", null, "Hello."), 201, BridgeUtteranceResponse);
  await expectJson(await say(mine.callId, "t3", "Carol", "Stop transcribing."), 201, BridgeUtteranceResponse);
  expect((await expectJson(await say(mine.callId, "t4", "Carol", "Secret."), 201, BridgeUtteranceResponse)).seq).toBe(
    null,
  );

  const read = await expectJson(
    await app.request(`/rooms/${mine.room}/calls/${mine.callId}`, { headers: mine.headers }),
    200,
    RoomCallResponse,
  );
  expect(read.transcript.map(({ speaker, text }) => ({ speaker, text }))).toEqual([
    { speaker: { name: "Carol" }, text: "Hi all." },
    { speaker: { name: "Participant" }, text: "Hello." },
  ]);
  const events = await expectJson(
    await app.request(`/rooms/${mine.room}/events?after=0`, { headers: mine.headers }),
    200,
    RoomEventsResponse,
  );
  expect(events.events.filter((event) => event.type === "call.transcription_paused")).toMatchObject([
    { author: { type: "system" }, payload: { callId: mine.callId } },
  ]);
  const other = await expectJson(
    await app.request(`/rooms/${theirs.room}/calls/${theirs.callId}`, { headers: theirs.headers }),
    200,
    RoomCallResponse,
  );
  expect(other.transcript).toEqual([]);
  // Their meeting still has its transcription: the pause was of the other call.
  expect((await expectJson(await say(theirs.callId, "t1", "Dan", "Hey."), 201, BridgeUtteranceResponse)).seq).not.toBe(
    null,
  );
});

// fails if: an agent the bridge brings into an external meeting's call stays `joining`, so the call's gate never lets
// it speak (#1255)
it("marks an agent in an external meeting's call when it enters the call's room", async () => {
  const deps = meetingDeps();
  const app = createApp(deps);
  const { mine, headers, room, callId } = await meetingOf(deps, ada);

  const joined = await app.request("/internal/call-media/webhooks", {
    method: "POST",
    headers: { authorization: FAKE_CALL_MEDIA_SIGNATURE },
    body: JSON.stringify({ kind: "participant_joined", room: callId, identity: toPublicId("agent", mine.agentId) }),
  });

  expect(joined.status).toBe(204);
  const active = await expectJson(
    await app.request(`/rooms/${room}/calls/active`, { headers }),
    200,
    ActiveCallResponse,
  );
  expect(active.call?.agents[0]?.state).toBe("in_call");
});

const usage = (windows: unknown[], headers: Record<string, string> = bridgeJson) => ({
  method: "POST",
  headers,
  body: JSON.stringify({ windows }),
});

// fails if: a minute the bridge sends again is written twice, the route takes a report without the bridge's token, or
// a call's minute can name an agent of another workspace's call
it("takes the bridge's minutes of a call once, only with its token, and never for another workspace's agent", async () => {
  const { deps, app, mine, callId } = await roomInACall();
  const theirs = await roomWithAgent(deps, zed);
  const person = toPublicId("user", mine.owner.userId);
  const minute = {
    source: "call_transcription",
    participant: person,
    windowStart: "2026-11-24T10:00:00.000Z",
    ms: 4200,
  };

  const path = `/internal/call-bridge/calls/${callId}/usage`;
  expect((await app.request(path, usage([minute], { "content-type": "application/json" }))).status).toBe(401);
  for (let sent = 0; sent < 2; sent += 1) {
    expect(await expectJson(await app.request(path, usage([minute])), 200, CallUsageResponse)).toEqual({
      leave: false,
    });
  }
  // #1339: no minute at all is the bridge asking whether the agents must leave.
  expect(await expectJson(await app.request(path, usage([])), 200, CallUsageResponse)).toEqual({ leave: false });
  const other = { ...minute, source: "call_session", participant: toPublicId("agent", theirs.agentId) };
  await expectJson(await app.request(path, usage([other])), 404, Problem);
  // Not a minute's start: refused before anything is written.
  await expectJson(
    await app.request(path, usage([{ ...minute, windowStart: "2026-11-24T10:00:30.000Z" }])),
    400,
    Problem,
  );

  const id = fromPublicId("call", callId) ?? "";
  expect(
    (await listCallUsageEvents(deps, mine.owner, { callId: id })).map((one) => [one.source, one.quantityMs]),
  ).toEqual([["call_transcription", 4200]]);
  expect(await listCallUsageEvents(deps, theirs.owner, { callId: id })).toEqual([]);
});
