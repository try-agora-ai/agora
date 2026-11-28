import { type CallJoinResponse, type CallResponse, type RoomEvent, StartCallBody } from "@agora/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import type { fakeRealtime } from "@/testing/fake-event-source.ts";
import { NO_ROOMS, ROOM_A, renderApp, SIGNED_IN, USER } from "@/testing/render-app.tsx";

// #1215 (ADR-0138): in the Room, an admin starts a call inside it, a member joins the call in progress, talks and
// leaves; the audio itself is faked (CallAudio), the API at the network edge.

const CALL_ID = "call_0199e5c2-7f3a-7b4c-8d5e-000000000001";
const SCOUT = "agent_0199e5c2-7f3a-7b4c-8d5e-000000000001";
const LEDGER = "agent_0199e5c2-7f3a-7b4c-8d5e-000000000002";
const BRUNO = "user_0199e5c2-7f3a-7b4c-8d5e-000000000009";
const CALL: CallResponse = {
  callId: CALL_ID,
  roomId: ROOM_A.id,
  state: "active",
  startedAt: "2026-11-22T10:00:00.000Z",
  platform: "livekit",
  meetingState: null,
  agents: [{ agentId: SCOUT, name: "Scout", state: "joining", silencedUntil: null, handRaised: false }],
};
const JOIN: CallJoinResponse = {
  callId: CALL_ID,
  url: "wss://media.test",
  token: "a-join-token",
  room: CALL_ID,
  identity: USER.id,
};

const CALL_B_ID = "call_0199e5c2-7f3a-7b4c-8d5e-000000000002";
const CALL_B: CallResponse = { ...CALL, callId: CALL_B_ID };

const ROOM_URL = `/api/rooms/${ROOM_A.id}`;
const ACTIVE = `${ROOM_URL}/calls/active?include=people`;
const JOIN_URL = `POST ${ROOM_URL}/call/join`;
type Answer = { status: number; body: unknown };
const NO_CALL: Answer = { status: 200, body: { call: null } };
const IN_CALL: Answer = { status: 200, body: { call: CALL } };
/** The call with Scout in it, or (#1294) gone from it while the call goes on. */
const WITH_SCOUT = (state: CallResponse["agents"][number]["state"], people: string[] = []): Answer => ({
  status: 200,
  body: {
    call: { ...CALL, people: people.map((userId) => ({ userId })), agents: [{ ...CALL.agents[0], state }] },
  },
});
const NOT_FOUND = (detail?: string) => ({
  status: 404,
  body: { type: "about:blank", title: "Not found", status: 404, code: "not_found", ...(detail && { detail }) },
});
const eventId = (seq: number) => `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`;
const started = (seq: number, by: string, callId = CALL_ID): RoomEvent => ({
  seq,
  eventId: eventId(seq),
  type: "call.started",
  author: { type: "user", id: by },
  payload: { callId, agentIds: [SCOUT], platform: "livekit" },
  createdAt: "2026-11-22T10:00:00.000Z",
});
const ended = (seq: number): RoomEvent => ({
  seq,
  eventId: eventId(seq),
  type: "call.ended",
  author: { type: "system" },
  payload: { callId: CALL_ID },
  createdAt: "2026-11-22T10:05:00.000Z",
});

function openRoom(
  routes: Parameters<typeof renderApp>[0],
  { admin, events = [], meetings = false }: { admin: boolean; events?: RoomEvent[]; meetings?: boolean },
) {
  return renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [ROOM_URL]: {
        status: 200,
        body: {
          ...ROOM_A,
          members: [
            { userId: USER.id, name: USER.name, role: admin ? "admin" : "member" },
            { userId: BRUNO, name: "Bruno Souza", role: "member" },
          ],
          agents: [
            { agentId: SCOUT, name: "Scout", archived: false },
            { agentId: LEDGER, name: "Ledger", archived: true },
          ],
          canStartCall: admin,
          canBringAgentToMeeting: meetings,
        },
      },
      [`${ROOM_URL}/events`]: { status: 200, body: { events, lastSeq: events.at(-1)?.seq ?? 0 } },
      ...routes,
    },
    `/rooms/${ROOM_A.id}`,
  );
}

const band = () => screen.getByRole("region", { name: "Call" });
/** #1294: the header's one call control, and a way to start a call from its menu. */
async function header() {
  const found = (await screen.findByRole("heading", { level: 1 })).closest("header");
  if (found === null) throw new Error("The Room has a header");
  return found;
}
async function startFromHeader(way: "Start a call in this Room" | "Bring an agent to a meeting") {
  fireEvent.keyDown(await within(await header()).findByRole("button", { name: "Call" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: way }));
}
async function waysToStart() {
  fireEvent.keyDown(await within(await header()).findByRole("button", { name: "Call" }), { key: "Enter" });
  const ways = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  return ways;
}
const always = <T,>(answer: T) => Array.from({ length: 30 }, () => answer);

// fails if: the start sends a Google Meet link, lists an archived agent, or the admin who started is not taken into it
it("an admin starts a call inside the Room from the header, and is taken into it", async () => {
  const { api, call } = openRoom(
    {
      [ACTIVE]: [NO_CALL, ...always(IN_CALL)],
      [`POST ${ROOM_URL}/calls`]: { status: 201, body: CALL },
      [JOIN_URL]: { status: 200, body: JOIN },
    },
    { admin: true },
  );
  await startFromHeader("Start a call in this Room");
  const dialog = await screen.findByRole("dialog", { name: "Start call" });
  expect(
    within(dialog)
      .getAllByRole("checkbox")
      .map((box) => box.closest("label")?.textContent),
  ).toEqual(["Scout"]);
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Scout" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Start call" }));

  await waitFor(() => expect(call.connections).toEqual([{ url: "wss://media.test", token: "a-join-token" }]));
  const body = StartCallBody.parse(api.bodies[0]);
  expect(body).not.toHaveProperty("meetingUrl");
  expect(body.agentIds).toEqual([SCOUT]);
  expect(band()).toHaveTextContent("In the call");
  expect(within(await header()).queryByRole("button", { name: "Call" })).toBeNull();
  expect(within(await header()).getByRole("button", { name: "In call" })).toBeVisible();
  expect(screen.getByRole("button", { name: "End call" })).toBeVisible();
});

// fails if: a member cannot join the call in progress, the Room's names do not reach the participants, or Leave keeps
// the audio connected
it("a member joins the call in progress, sees who is in it, and leaves", async () => {
  const { api, call } = openRoom(
    { [ACTIVE]: always(WITH_SCOUT("in_call")), [JOIN_URL]: { status: 200, body: JOIN } },
    { admin: false, events: [started(1, BRUNO)] },
  );
  // #1294: whoever comes into the Room sees the call in its header, with its agents, and joins it there.
  const join = await within(await header()).findByRole("button", { name: "Join call" });
  expect(join).toHaveAccessibleDescription("Call in progress with Scout");
  expect(screen.queryByRole("region", { name: "Call" })).toBeNull();
  fireEvent.click(join);
  await waitFor(() => expect(call.open()).toBe(1));
  expect(api.requests).toContain(JOIN_URL);
  act(() =>
    call.update({
      participants: [
        { identity: USER.id, name: "token name", speaking: false, muted: false, self: true },
        { identity: BRUNO, name: "token name", speaking: true, muted: false, self: false },
        { identity: SCOUT, name: "token name", speaking: false, muted: true, self: false },
      ],
    }),
  );
  const people = within(screen.getByRole("list", { name: "People in the call" }))
    .getAllByRole("listitem")
    .map((item) => {
      // The face's initials are decorative (aria-hidden); the text read is the rest.
      const read = item.cloneNode(true);
      if (!(read instanceof HTMLElement)) throw new Error("A list item is an element");
      for (const hidden of read.querySelectorAll("[aria-hidden]")) hidden.remove();
      return read.textContent;
    });
  expect(people).toEqual(["Ada Lovelace (you)", "Bruno SouzaSpeaking", "ScoutMuted"]);
  // #1294: once in, the header shows everyone else connected, people included.
  expect(within(await header()).getByRole("button", { name: "In call" })).toHaveAccessibleDescription(
    "Call in progress with Bruno Souza and Scout",
  );
  fireEvent.click(screen.getByRole("button", { name: "Mute" }));
  expect(screen.getByRole("button", { name: "Unmute" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("button", { name: "End call" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Leave" }));
  expect(call.open()).toBe(0);
  expect(screen.queryByRole("region", { name: "Call" })).toBeNull();
  within(await header()).getByRole("button", { name: "Join call" });
});

// fails if: the header shows an agent that left the call as still in it (#1294)
it("the header does not show an agent that left the call as in it", async () => {
  openRoom({ [ACTIVE]: always(WITH_SCOUT("left")) }, { admin: false, events: [started(1, BRUNO)] });
  const join = await within(await header()).findByRole("button", { name: "Join call" });
  expect(join).toHaveAccessibleDescription("Call in progress");
});

// fails if: whoever has not joined does not see the people in the call, by the Room's names, or sees themselves (#1294)
it("before joining, the header shows the people in the call by the Room's names, then its agents", async () => {
  openRoom(
    { [ACTIVE]: always(WITH_SCOUT("in_call", [BRUNO, USER.id])) },
    { admin: false, events: [started(1, BRUNO)] },
  );
  const join = await within(await header()).findByRole("button", { name: "Join call" });
  await waitFor(() => expect(join).toHaveAccessibleDescription("Call in progress with Bruno Souza and Scout"));
});

// fails if: the API's refusal to let the person in is not shown, or the audio connects anyway
it("says why the person could not join", async () => {
  const { call } = openRoom(
    { [ACTIVE]: always(IN_CALL), [JOIN_URL]: NOT_FOUND("This Room has no call to join.") },
    { admin: false, events: [started(1, BRUNO)] },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Join call" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("This Room has no call to join.");
  expect(call.connections).toEqual([]);
  screen.getByRole("button", { name: "Join call" });
});

// fails if: the tab the server replaced stays in the call, leaves with no word of the other tab, or joins again on its own
it("says this tab left because the call was joined from another tab, and does not rejoin", async () => {
  const { call } = openRoom(
    { [ACTIVE]: always(WITH_SCOUT("in_call")), [JOIN_URL]: always({ status: 200, body: JOIN }) },
    { admin: false, events: [started(1, BRUNO)] },
  );
  fireEvent.click(await within(await header()).findByRole("button", { name: "Join call" }));
  await waitFor(() => expect(call.open()).toBe(1));
  act(() => call.gone("moved"));
  expect(screen.getByRole("alert")).toHaveTextContent("You joined this call from another tab.");
  expect(call.open()).toBe(0);
  expect(within(await header()).getByRole("button", { name: "Join call" })).toBeVisible();
  expect(call.open()).toBe(0);
});

// fails if: a failure of the media server to take the person in leaves them shown in the call
it("says the audio could not connect, and lets the person try again", async () => {
  const { call } = openRoom(
    { [ACTIVE]: always(WITH_SCOUT("in_call")), [JOIN_URL]: always({ status: 200, body: JOIN }) },
    { admin: false, events: [started(1, BRUNO)] },
  );
  // #1294: whoever comes into the Room sees the call in its header, with its agents, and joins it there.
  const join = await within(await header()).findByRole("button", { name: "Join call" });
  expect(join).toHaveAccessibleDescription("Call in progress with Scout");
  expect(screen.queryByRole("region", { name: "Call" })).toBeNull();
  fireEvent.click(join);
  await waitFor(() => expect(call.open()).toBe(1));
  act(() => call.gone("failed"));
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn't connect to the call. Try again.");
  expect(call.open()).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "Join call" }));
  await waitFor(() => expect(call.open()).toBe(1));
});

/** Opens the stream of the Room, once. */
async function stream(live: ReturnType<typeof fakeRealtime>) {
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  return source;
}

// fails if: the audio stays connected once the call ended
it("leaves the audio when the call ends", async () => {
  const active = always(IN_CALL);
  const { live, call } = openRoom(
    { [ACTIVE]: active, [JOIN_URL]: { status: 200, body: JOIN } },
    { admin: false, events: [started(1, BRUNO)] },
  );
  const source = await stream(live);
  fireEvent.click(await screen.findByRole("button", { name: "Join call" }));
  await waitFor(() => expect(call.open()).toBe(1));
  active.splice(0, active.length, ...always(NO_CALL));
  act(() => source.emit("room.event", { roomId: ROOM_A.id, event: ended(2) }, "2"));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Call" })).toBeNull(), { timeout: 2_000 });
  // #1355: the band goes in the commit, the audio leaves in the unmount's passive effect, a scheduler step later;
  // under load the check above runs between the two, so the count is waited for, not read at once.
  await waitFor(() => expect(call.open()).toBe(0));
});

// fails if: a call started after the one the person was in connects them again on its own, with the old token
it("a new call after the end is joined anew", async () => {
  const active = always(IN_CALL);
  const { live, call } = openRoom(
    { [ACTIVE]: active, [JOIN_URL]: { status: 200, body: JOIN } },
    { admin: false, events: [started(1, BRUNO)] },
  );
  const source = await stream(live);
  fireEvent.click(await screen.findByRole("button", { name: "Join call" }));
  await waitFor(() => expect(call.open()).toBe(1));
  active.splice(0, active.length, ...always(NO_CALL));
  act(() => source.emit("room.event", { roomId: ROOM_A.id, event: ended(2) }, "2"));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Call" })).toBeNull(), { timeout: 2_000 });
  active.splice(0, active.length, ...always(IN_CALL));
  act(() => source.emit("room.event", { roomId: ROOM_A.id, event: started(3, BRUNO) }, "3"));
  expect(await screen.findByRole("button", { name: "Join call" }, { timeout: 2_000 })).toBeVisible();
  expect(call.open()).toBe(0);
  expect(call.connections).toHaveLength(1);
});

// fails if: a token the API gave for a call other than the one the person asked to join connects them to it
it("does not connect to a call other than the one the person joined, even once it is the Room's", async () => {
  const active = always(IN_CALL);
  const { api, live, call } = openRoom(
    { [ACTIVE]: active, [JOIN_URL]: { status: 200, body: { ...JOIN, callId: CALL_B_ID, room: CALL_B_ID } } },
    { admin: false, events: [started(1, BRUNO)] },
  );
  const source = await stream(live);
  fireEvent.click(await screen.findByRole("button", { name: "Join call" }));
  await waitFor(() => expect(api.requests).toContain(JOIN_URL));
  // The answer for another call is dropped: the person is out again, and the header offers Join call.
  await within(await header()).findByRole("button", { name: "Join call" });
  await act(async () => undefined);
  expect(call.connections).toEqual([]);
  active.splice(0, active.length, ...always({ status: 200, body: { call: CALL_B } }));
  act(() => source.emit("room.event", { roomId: ROOM_A.id, event: ended(2) }, "2"));
  act(() => source.emit("room.event", { roomId: ROOM_A.id, event: started(3, BRUNO, CALL_B_ID) }, "3"));
  await waitFor(() => expect(api.requests.filter((r) => r === `GET ${ACTIVE}`).length).toBeGreaterThan(2));
  await act(async () => undefined);
  expect(call.connections).toEqual([]);
  screen.getByRole("button", { name: "Join call" });
});

// fails if: the audio of a call stays connected after another call took its place in the Room
it("leaves the audio when another call takes the place of the one the person is in", async () => {
  const active = always(IN_CALL);
  const { live, call } = openRoom(
    { [ACTIVE]: active, [JOIN_URL]: { status: 200, body: JOIN } },
    { admin: false, events: [started(1, BRUNO)] },
  );
  const source = await stream(live);
  fireEvent.click(await screen.findByRole("button", { name: "Join call" }));
  await waitFor(() => expect(call.open()).toBe(1));
  active.splice(0, active.length, ...always({ status: 200, body: { call: CALL_B } }));
  act(() => source.emit("room.event", { roomId: ROOM_A.id, event: ended(2) }, "2"));
  act(() => source.emit("room.event", { roomId: ROOM_A.id, event: started(3, BRUNO, CALL_B_ID) }, "3"));
  await waitFor(() => expect(call.open()).toBe(0), { timeout: 2_000 });
  expect(within(await header()).getByRole("button", { name: "Join call" })).toBeEnabled();
});

// fails if: an admin's End call sends nothing, or the band stays after it
it("an admin ends the call in progress, and the band goes", async () => {
  const { api } = openRoom(
    {
      [ACTIVE]: [IN_CALL, IN_CALL, NO_CALL],
      [`DELETE ${ROOM_URL}/calls/${CALL_ID}`]: { status: 200, body: { ...CALL, state: "ended" } },
    },
    { admin: true },
  );
  fireEvent.click(await screen.findByRole("button", { name: "End call" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Call" })).toBeNull());
  expect(api.requests).toContain(`DELETE ${ROOM_URL}/calls/${CALL_ID}`);
  expect(await within(await header()).findByRole("button", { name: "Call" })).toBeVisible();
});

// fails if: whoever started the call cannot end it because they are not an admin
it("whoever started the call may end it", async () => {
  openRoom({ [ACTIVE]: IN_CALL }, { admin: false, events: [started(1, USER.id)] });
  expect(await screen.findByRole("button", { name: "End call" })).toBeVisible();
});

// fails if: a Room shows anything of calls on a server without LIVEKIT_* (every route of calls answers 404, and the
// Room does not offer to start one)
it("a Room shows nothing of calls on a server without the call media", async () => {
  const { api } = openRoom(
    { [ACTIVE]: NOT_FOUND(), [`${ROOM_URL}/calls`]: NOT_FOUND() },
    { admin: false, events: [started(1, BRUNO), ended(2)] },
  );
  await waitFor(() => expect(api.requests).toContain(`GET ${ACTIVE}`));
  await act(async () => undefined);
  expect(screen.queryByRole("button", { name: "Meetings" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Call" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Call" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Join call" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Open in Calls/ })).toBeNull();
});

// #1244 (ADR-0143): a member brings an agent to an external meeting from the Room.
const MEET = "https://meet.google.com/abc-defg-hij";
const inMeeting = (meetingState: CallResponse["meetingState"], callId = CALL_ID): CallResponse => ({
  ...CALL,
  callId,
  platform: "google_meet",
  meetingState,
});
const IN_MEETING = (meetingState: CallResponse["meetingState"], callId = CALL_ID): Answer => ({
  status: 200,
  body: { call: inMeeting(meetingState, callId) },
});

// fails if: a member who is not an admin cannot bring an agent to a meeting, the link is not sent, or the Room's audio
// is joined or offered for a call that happens in the meeting
it("a member brings an agent to a Google Meet meeting from the header, and the band follows it without the Room's audio", async () => {
  const { api, call } = openRoom(
    {
      [ACTIVE]: [NO_CALL, IN_MEETING("lobby"), ...always(IN_MEETING("lobby"))],
      [`POST ${ROOM_URL}/calls`]: { status: 201, body: inMeeting(null) },
    },
    { admin: false, meetings: true },
  );
  expect(await waysToStart()).toEqual(["Bring an agent to a meeting"]);
  await startFromHeader("Bring an agent to a meeting");
  const dialog = await screen.findByRole("dialog", { name: "Bring agent to meeting" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Meeting link" }), { target: { value: MEET } });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Scout" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Bring to meeting" }));

  await waitFor(() => expect(band()).toHaveTextContent("Scout is joining the Google Meet meeting…"));
  const body = StartCallBody.parse(api.bodies[0]);
  expect(body).toMatchObject({ meetingUrl: MEET, agentIds: [SCOUT] });
  expect(api.requests).not.toContain(JOIN_URL);
  expect(call.connections).toEqual([]);
  expect(screen.queryByRole("button", { name: "Join call" })).toBeNull();
  expect(within(await header()).getByRole("button", { name: "Call in Google Meet" })).toBeVisible();
});

// fails if: "Bring agent to meeting" shows on a server without the meeting gateway
it("a Room does not offer to bring an agent to a meeting without the meeting gateway", async () => {
  openRoom({ [ACTIVE]: NO_CALL }, { admin: true, meetings: false });
  expect(await waysToStart()).toEqual(["Start a call in this Room"]);
});

// fails if: Try again does not end the refused call and bring the same agents back, or a start that fails after the
// end is lost with the band
it("after the meeting refused the agent, Try again ends the call and brings the same agent back, showing a failure", async () => {
  // The readings of the call answer the refused one until Try again, and none after it.
  const readings = always(IN_MEETING("denied"));
  const { api } = openRoom(
    {
      [ACTIVE]: readings,
      [`DELETE ${ROOM_URL}/calls/${CALL_ID}`]: { status: 200, body: { ...CALL, state: "ended" } },
      [`POST ${ROOM_URL}/calls`]: [
        {
          status: 409,
          body: {
            type: "about:blank",
            title: "Call in progress",
            status: 409,
            code: "call_in_progress",
            detail: "This Room is already in a call. End it before starting another.",
          },
        },
        { status: 201, body: inMeeting("joining", CALL_B_ID) },
      ],
    },
    { admin: false, meetings: true, events: [started(1, USER.id)] },
  );
  expect(await screen.findByText("Google Meet did not let Scout in")).toBeVisible();
  const tryAgain = await screen.findByRole("button", { name: "Try again" });
  readings.splice(0, readings.length, ...always(NO_CALL));
  fireEvent.click(tryAgain);

  const dialog = await screen.findByRole("dialog", { name: "Bring agent to meeting" });
  expect(api.requests).toContain(`DELETE ${ROOM_URL}/calls/${CALL_ID}`);
  expect(within(dialog).getByRole("checkbox", { name: "Scout" })).toBeChecked();
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Meeting link" }), { target: { value: MEET } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Bring to meeting" }));
  expect(
    await within(dialog).findByText("This Room is already in a call. End it before starting another."),
  ).toBeVisible();

  readings.splice(0, readings.length, ...always(IN_MEETING("joining", CALL_B_ID)));
  fireEvent.click(within(dialog).getByRole("button", { name: "Bring to meeting" }));
  await waitFor(() => expect(band()).toHaveTextContent("Scout is joining the Google Meet meeting…"));
  expect(StartCallBody.parse(api.bodies.at(-1))).toMatchObject({ meetingUrl: MEET, agentIds: [SCOUT] });
});
