import type { CallPlatform, RoomCallResponse, RoomEvent } from "@agora/contracts";
import { fireEvent, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, ROOM_A, renderApp, roomDetail, SIGNED_IN, USER } from "@/testing/render-app.tsx";

// #1043: a call reads in the chat as one card where it started; its lines are read in Calls, in Room details.

const CALL_1 = "call_0199e5c2-7f3a-7b4c-8d5e-000000000001";
const CALL_2 = "call_0199e5c2-7f3a-7b4c-8d5e-000000000002";
const AGENT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9";
const at = "2026-10-02T10:00:00.000Z";
const eventId = (seq: number) => `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`;
const started = (seq: number, callId: string, platform: CallPlatform = "google_meet"): RoomEvent => ({
  seq,
  eventId: eventId(seq),
  type: "call.started",
  author: { type: "user", id: USER.id },
  payload: { callId, agentIds: [AGENT], platform },
  createdAt: at,
});
const ended = (seq: number, callId: string): RoomEvent => ({
  seq,
  eventId: eventId(seq),
  type: "call.ended",
  author: { type: "system" },
  payload: { callId },
  createdAt: at,
});
const utterance = (seq: number, callId: string, name: string, text: string): RoomEvent => ({
  seq,
  eventId: eventId(seq),
  type: "call.utterance",
  author: { type: "system" },
  payload: { callId, speaker: { name }, text, durationMs: 1200 },
  createdAt: at,
});
const reply = (seq: number, text: string): RoomEvent => ({
  seq,
  eventId: eventId(seq),
  type: "message.posted",
  author: { type: "agent", id: AGENT },
  payload: { text },
  createdAt: at,
});

const CALLS = `/api/rooms/${ROOM_A.id}/calls`;

function openRoom(events: RoomEvent[], routes: Parameters<typeof renderApp>[0] = {}) {
  return renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events, lastSeq: events.at(-1)?.seq ?? 0 } },
      [`${CALLS}/active?include=people`]: { status: 200, body: { call: null } },
      ...routes,
    },
    `/rooms/${ROOM_A.id}`,
  );
}

const cardTexts = async () =>
  (await screen.findAllByRole("button", { name: / · Open in Calls/ })).map((card) => card.textContent);

// fails if: the chat still shows each line spoken, a call gets more than one card, or an agent's reply is folded away
it("each call is one card with its number of lines, the lines out of the chat and the replies in it", async () => {
  openRoom([
    started(1, CALL_1),
    utterance(2, CALL_1, USER.name, "What is the deadline?"),
    reply(3, "The launch is on Friday."),
    utterance(4, CALL_1, "Grace Hopper", "Great."),
    ended(5, CALL_1),
    started(6, CALL_2),
    utterance(7, CALL_2, USER.name, "New call here."),
  ]);

  const conversation = await screen.findByRole("log", { name: "Conversation" });
  await within(conversation).findByText("The launch is on Friday.");
  expect(await cardTexts()).toEqual([
    "Google Meet call · 2 lines · Open in Calls",
    "Google Meet call · 1 line · Open in CallsLive",
  ]);
  expect(within(conversation).queryByText(/What is the deadline\?/)).toBeNull();
  expect(within(conversation).queryByText(/New call here\./)).toBeNull();
  expect(within(conversation).getAllByRole("article")).toHaveLength(1);
});

// fails if: a call whose start is in an older page loses its card, gets one per line, or is not named after its
// platform, which the call itself tells while its start is not loaded, however old the call is (#1293)
it("a call whose start is not loaded yet has its card at its first loaded line, named by the call", async () => {
  const call: RoomCallResponse = {
    callId: CALL_1,
    state: "active",
    platform: "zoom",
    title: "Zoom call",
    startedAt: at,
    endedAt: null,
    scheduledFor: null,
    agents: [{ agentId: AGENT, name: "Atlas" }],
    lines: 2,
    hasSummary: false,
    transcript: [],
    summary: null,
    notes: null,
  };
  const { api } = openRoom(
    [utterance(8, CALL_1, USER.name, "Still here."), utterance(9, CALL_1, USER.name, "And here.")],
    { [`${CALLS}/${CALL_1}`]: { status: 200, body: call } },
  );

  await screen.findByRole("button", { name: /^Zoom call/ });
  expect(await cardTexts()).toEqual(["Zoom call · 2 lines · Open in CallsLive"]);
  expect(api.requests.filter((request) => request === `GET ${CALLS}/${CALL_1}`)).toHaveLength(1);
});

// fails if: the answer for one call whose start is not loaded cuts short the reading of another one, which is then
// read again or never (#1293)
it("every call whose start is not loaded is named by its own reading", async () => {
  const callPage = (callId: string, platform: CallPlatform, title: string): RoomCallResponse => ({
    callId,
    state: "ended",
    platform,
    title,
    startedAt: at,
    endedAt: at,
    scheduledFor: null,
    agents: [{ agentId: AGENT, name: "Atlas" }],
    lines: 1,
    hasSummary: false,
    transcript: [],
    summary: null,
    notes: null,
  });
  let answerTeams: (reply: { status: number; body: RoomCallResponse }) => void = () => undefined;
  const teams = new Promise<{ status: number; body: RoomCallResponse }>((resolve) => {
    answerTeams = resolve;
  });
  const { api } = openRoom(
    [
      utterance(8, CALL_1, USER.name, "Still here."),
      ended(9, CALL_1),
      utterance(10, CALL_2, USER.name, "And here."),
      ended(11, CALL_2),
    ],
    {
      [`${CALLS}/${CALL_1}`]: { status: 200, body: callPage(CALL_1, "livekit", "Room call") },
      [`${CALLS}/${CALL_2}`]: teams,
    },
  );

  // The first answer comes while the second call is still being read.
  await screen.findByRole("button", { name: /^Room call/ });
  answerTeams({ status: 200, body: callPage(CALL_2, "teams", "Microsoft Teams call") });
  await screen.findByRole("button", { name: /^Microsoft Teams call/ });
  expect(await cardTexts()).toEqual([
    "Room call · 1 line · Open in Calls",
    "Microsoft Teams call · 1 line · Open in Calls",
  ]);
  const conversation = screen.getByRole("log", { name: "Conversation" });
  expect(within(conversation).getByText("The Room call ended")).toBeTruthy();
  expect(within(conversation).getByText("The Microsoft Teams call ended")).toBeTruthy();
  expect(api.requests.filter((request) => request === `GET ${CALLS}/${CALL_2}`)).toHaveLength(1);
});

// fails if: a call inside the Room reads as a Google Meet call, or an external meeting's call loses its platform (#1293)
it("a call of the Room reads as a Room call, and an external meeting's call by its platform", async () => {
  openRoom([
    started(1, CALL_1, "livekit"),
    utterance(2, CALL_1, USER.name, "Hello."),
    ended(3, CALL_1),
    started(4, CALL_2, "zoom"),
  ]);

  expect(await cardTexts()).toEqual(["Room call · 1 line · Open in Calls", "Zoom call · 0 lines · Open in CallsLive"]);
  const conversation = screen.getByRole("log", { name: "Conversation" });
  expect(within(conversation).getByText("The Room call ended")).toBeTruthy();
  expect(conversation.textContent).not.toContain("Google Meet");
});

// fails if: the card does not open its own call in the Calls section of Room details (#1294)
it("the card opens the call in the Calls section of Room details", async () => {
  const page: RoomCallResponse = {
    callId: CALL_1,
    state: "ended",
    platform: "google_meet",
    title: "Google Meet call",
    startedAt: at,
    endedAt: "2026-10-02T10:20:00.000Z",
    scheduledFor: null,
    agents: [{ agentId: AGENT, name: "Atlas" }],
    lines: 1,
    hasSummary: false,
    transcript: [{ seq: 2, speaker: { name: USER.name }, text: "What is the deadline?", createdAt: at }],
    summary: null,
    notes: null,
  };
  const { api } = openRoom(
    [started(1, CALL_1), utterance(2, CALL_1, USER.name, "What is the deadline?"), ended(3, CALL_1)],
    { [`${CALLS}/${CALL_1}`]: { status: 200, body: page } },
  );

  fireEvent.click(await screen.findByRole("button", { name: /^Google Meet call/ }));

  const details = await screen.findByRole("complementary", { name: "Room details" });
  expect(within(details).getByRole("button", { name: "Calls" })).toHaveAttribute("aria-current", "location");
  fireEvent.mouseDown(await within(details).findByRole("tab", { name: "Transcript · 1" }));
  expect(await within(details).findByText("What is the deadline?")).toBeTruthy();
  fireEvent.click(within(details).getByRole("button", { name: "All calls" }));
  expect(await within(details).findByRole("heading", { name: "Calls" })).toBeVisible();
  expect(api.requests).toContain(`GET ${CALLS}/${CALL_1}`);
});

// fails if: the call history is still a button of the Room's header, or Calls in Room details does not list the calls
it("the Room's calls are a section of Room details, not a button of the header", async () => {
  openRoom([started(1, CALL_1), ended(2, CALL_1)], { [CALLS]: { status: 200, body: { calls: [] } } });

  await screen.findByRole("button", { name: /^Google Meet call/ });
  expect(screen.queryByRole("button", { name: "Meetings" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Room details" }));
  const details = await screen.findByRole("complementary", { name: "Room details" });
  fireEvent.click(within(details).getByRole("button", { name: "Calls" }));
  expect(await within(details).findByText("No calls yet.")).toBeTruthy();
});

// fails if: the Room does not show that someone in an external meeting paused its transcription, or the lines of its
// external speakers (by the name the meeting showed, or "Participant") are not counted in the call's card (#1255)
it("an external meeting's call counts its external speakers' lines and shows the transcription paused", async () => {
  openRoom([
    started(1, CALL_1),
    utterance(2, CALL_1, "Carol", "Shall we start?"),
    utterance(3, CALL_1, "Participant", "Yes."),
    {
      seq: 4,
      eventId: eventId(4),
      type: "call.transcription_paused",
      author: { type: "system" },
      payload: { callId: CALL_1 },
      createdAt: at,
    },
  ]);

  const conversation = await screen.findByRole("log", { name: "Conversation" });
  expect(await within(conversation).findByText("Transcription paused at someone's request")).toBeTruthy();
  expect(await cardTexts()).toEqual(["Google Meet call · 2 lines · Open in CallsLive"]);
});

// fails if: the Room does not show the system's line of a call that ended with no line spoken in it (#1278)
it("a call with no line shows the system's line that there was nothing to summarize", async () => {
  openRoom([
    started(1, CALL_1),
    ended(2, CALL_1),
    {
      seq: 3,
      eventId: eventId(3),
      type: "call.nothing_to_summarize",
      author: { type: "system" },
      payload: { callId: CALL_1 },
      createdAt: at,
    },
  ]);

  const conversation = await screen.findByRole("log", { name: "Conversation" });
  expect(await within(conversation).findByText("Nothing to summarize: no one spoke in this call")).toBeTruthy();
});

// fails if: the Room does not show the system's line of a call whose workspace ran out of credits (#1339, ADR-0155)
it("a call out of credits shows the system's line that its agents leave", async () => {
  openRoom([
    started(1, CALL_1),
    {
      seq: 2,
      eventId: eventId(2),
      type: "call.out_of_credits",
      author: { type: "system" },
      payload: { callId: CALL_1 },
      createdAt: at,
    },
  ]);

  const conversation = await screen.findByRole("log", { name: "Conversation" });
  expect(
    await within(conversation).findByText(
      "This workspace is out of credits: agents leave this call within 5 minutes, and new calls start without them",
    ),
  ).toBeTruthy();
});

// fails if: the Room does not say why the agents left a call no one spoke in (#1370, ADR-0165)
it("a call no one spoke in for 10 minutes shows the system's line that its agents left", async () => {
  openRoom([
    started(1, CALL_1),
    {
      seq: 2,
      eventId: eventId(2),
      type: "call.agents_idle",
      author: { type: "system" },
      payload: { callId: CALL_1, idleMinutes: 10 },
      createdAt: at,
    },
  ]);

  const conversation = await screen.findByRole("log", { name: "Conversation" });
  expect(await within(conversation).findByText("No one spoke for 10 minutes: agents left this call")).toBeTruthy();
});
