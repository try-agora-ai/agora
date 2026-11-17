import { type CallResponse, type RoomEvent, StartCallBody } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { fakeRealtime } from "@/testing/fake-event-source.ts";
import { NO_ROOMS, ROOM_A, renderApp, SIGNED_IN, USER } from "@/testing/render-app.tsx";
import { CallStrip } from "./call-strip.tsx";

// #1043: while the Room is in a Google Meet call, a band above the conversation says so, with each agent's state.

const CALL_ID = "call_0199e5c2-7f3a-7b4c-8d5e-000000000001";
const SCOUT = "agent_0199e5c2-7f3a-7b4c-8d5e-000000000001";
const LEDGER = "agent_0199e5c2-7f3a-7b4c-8d5e-000000000002";
const OTHER_USER = "user_0199e5c2-7f3a-7b4c-8d5e-000000000009";
const MEET = "https://meet.google.com/abc-defg-hij";
const agent = (agentId: string, name: string, more: Partial<CallResponse["agents"][number]> = {}) => ({
  agentId,
  name,
  state: "in_call" as const,
  silencedUntil: null,
  handRaised: false,
  ...more,
});
const CALL: CallResponse = {
  callId: CALL_ID,
  roomId: ROOM_A.id,
  state: "active",
  startedAt: "2026-10-02T10:00:00.000Z",
  agents: [agent(SCOUT, "Scout", { state: "joining" })],
};

const chips = () =>
  within(screen.getByRole("list", { name: "Agents in the call" }))
    .getAllByRole("listitem")
    .map((chip) => chip.textContent);

// fails if: a state of the agents reads wrong, or a mute already over still shows
it("shows each agent's state in the call", () => {
  const mutedUntil = new Date(2026, 9, 2, 15, 30);
  render(
    <CallStrip
      now={new Date(2026, 9, 2, 15, 0)}
      call={{
        ...CALL,
        agents: [
          agent(SCOUT, "Joining", { state: "joining" }),
          agent(SCOUT.replace("1", "3"), "Waiting", { state: "waiting_room" }),
          agent(SCOUT.replace("1", "4"), "Listening"),
          agent(SCOUT.replace("1", "5"), "Raised", { handRaised: true }),
          agent(SCOUT.replace("1", "6"), "Muted", { silencedUntil: mutedUntil.toISOString() }),
          agent(SCOUT.replace("1", "7"), "Unmuted", { silencedUntil: new Date(2026, 9, 2, 14, 0).toISOString() }),
          agent(SCOUT.replace("1", "8"), "Left", { state: "left" }),
          agent(SCOUT.replace("1", "9"), "Failed", { state: "failed" }),
        ],
      }}
      canEnd={false}
      ending={false}
      endError={null}
      onEnd={() => undefined}
    />,
  );
  expect(screen.getByRole("region", { name: "Call" })).toHaveTextContent("In a Google Meet call");
  expect(chips()).toEqual([
    "Joining·Joining…",
    "Waiting·Waiting to be admitted",
    "Listening·Listening",
    "Raised·Has something to add",
    "Muted·Muted until 3:30 PM",
    "Unmuted·Listening",
    "Left·Left",
    "Failed·Couldn't join",
  ]);
  expect(screen.queryByRole("button", { name: "End call" })).toBeNull();
});

it("offers End call to whoever may end it, and says why it did not end", () => {
  const onEnd = vi.fn();
  render(<CallStrip call={CALL} canEnd ending={false} endError="Not allowed." onEnd={onEnd} />);
  fireEvent.click(screen.getByRole("button", { name: "End call" }));
  expect(onEnd).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert")).toHaveTextContent("Not allowed.");
});

// The Room, with the API faked at the network edge.

const ROOM_URL = `/api/rooms/${ROOM_A.id}`;
const ACTIVE = `${ROOM_URL}/calls/active`;
const NO_CALL: { status: number; body: unknown } = { status: 200, body: { call: null } };
const eventId = (seq: number) => `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`;
const started = (seq: number, by: string): RoomEvent => ({
  seq,
  eventId: eventId(seq),
  type: "call.started",
  author: { type: "user", id: by },
  payload: { callId: CALL_ID, agentIds: [SCOUT], platform: "google_meet" },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const ended = (seq: number): RoomEvent => ({
  seq,
  eventId: eventId(seq),
  type: "call.ended",
  author: { type: "system" },
  payload: { callId: CALL_ID },
  createdAt: "2026-10-02T10:05:00.000Z",
});

function openRoom(
  routes: Parameters<typeof renderApp>[0],
  { admin, events = [] }: { admin: boolean; events?: RoomEvent[] },
) {
  return renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": NO_ROOMS,
      [ROOM_URL]: {
        status: 200,
        body: {
          ...ROOM_A,
          members: [{ userId: USER.id, name: USER.name, role: admin ? "admin" : "member" }],
          agents: [
            { agentId: SCOUT, name: "Scout", archived: false },
            { agentId: LEDGER, name: "Ledger", archived: true },
          ],
          canStartCall: admin,
        },
      },
      [`${ROOM_URL}/events`]: { status: 200, body: { events, lastSeq: events.at(-1)?.seq ?? 0 } },
      ...routes,
    },
    `/rooms/${ROOM_A.id}`,
  );
}

// fails if: the dialog lists an archived agent, the call is not sent as the contract says, or the band does not show
it("an admin adds an agent to a call from the header, and the band shows it joining", async () => {
  const { api } = openRoom(
    {
      [ACTIVE]: [NO_CALL, { status: 200, body: { call: CALL } }],
      [`POST ${ROOM_URL}/calls`]: { status: 201, body: CALL },
    },
    { admin: true },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add agent to call" }));
  const dialog = await screen.findByRole("dialog", { name: "Add agent to call" });
  expect(
    within(dialog)
      .getAllByRole("checkbox")
      .map((box) => box.closest("label")?.textContent),
  ).toEqual(["Scout"]);
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Google Meet link" }), { target: { value: MEET } });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Scout" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add to call" }));

  expect(await screen.findByRole("region", { name: "Call" })).toHaveTextContent("In a Google Meet call");
  expect(chips()).toEqual(["Scout·Joining…"]);
  const body = StartCallBody.parse(api.bodies[0]);
  expect({ meetingUrl: body.meetingUrl, agentIds: body.agentIds }).toEqual({ meetingUrl: MEET, agentIds: [SCOUT] });
  expect(screen.queryByRole("button", { name: "Add agent to call" })).toBeNull();
  expect(screen.getByRole("button", { name: "End call" })).toBeVisible();
});

// fails if: the API's refusal is not shown in the dialog
it("shows the API's refusal in the dialog", async () => {
  openRoom(
    {
      [ACTIVE]: NO_CALL,
      [`POST ${ROOM_URL}/calls`]: {
        status: 503,
        body: {
          type: "about:blank",
          title: "Calls unavailable",
          status: 503,
          code: "calls_unavailable",
          detail: "Agents cannot join calls on this server.",
        },
      },
    },
    { admin: true },
  );
  fireEvent.click(await screen.findByRole("button", { name: "Add agent to call" }));
  const dialog = await screen.findByRole("dialog", { name: "Add agent to call" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Google Meet link" }), { target: { value: MEET } });
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "Scout" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add to call" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Agents cannot join calls on this server.");
});

// fails if: the call in progress is not read on opening, End call sends nothing, or the band stays after it
it("an admin ends the call in progress, and the band goes", async () => {
  const { api } = openRoom(
    {
      [ACTIVE]: [{ status: 200, body: { call: CALL } }, { status: 200, body: { call: CALL } }, NO_CALL],
      [`DELETE ${ROOM_URL}/calls/${CALL_ID}`]: { status: 200, body: { ...CALL, state: "ended" } },
    },
    { admin: true },
  );
  fireEvent.click(await screen.findByRole("button", { name: "End call" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Call" })).toBeNull());
  expect(api.requests).toContain(`DELETE ${ROOM_URL}/calls/${CALL_ID}`);
  expect(await screen.findByRole("button", { name: "Add agent to call" })).toBeVisible();
});

/** Opens the stream of the Room, once. */
async function stream(live: ReturnType<typeof fakeRealtime>) {
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  return source;
}

// fails if: a member who cannot start calls never reads the call, gets End call, or keeps the band once it ended
it("a member sees the call another person started, without End call, until it ends", async () => {
  const inCall: { status: number; body: unknown } = { status: 200, body: { call: CALL } };
  // Every reading answers the call until the API hears it ended; then none does.
  const active = Array.from({ length: 20 }, () => inCall);
  const { live } = openRoom({ [ACTIVE]: active }, { admin: false, events: [started(1, OTHER_USER)] });
  expect(await screen.findByRole("region", { name: "Call" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "End call" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add agent to call" })).toBeNull();
  const source = await stream(live);
  expect(await screen.findByRole("region", { name: "Call" })).toBeVisible();
  active.splice(0, active.length, ...Array.from({ length: 20 }, () => NO_CALL));
  act(() => source.emit("room.event", { roomId: ROOM_A.id, event: ended(2) }, "2"));
  // Sooner than the 5 s poll: the event itself makes the Room read the call again.
  await waitFor(() => expect(screen.queryByRole("region", { name: "Call" })).toBeNull(), { timeout: 2_000 });
});

// fails if: who started the call cannot end it because they are not an admin
it("whoever started the call may end it", async () => {
  openRoom({ [ACTIVE]: { status: 200, body: { call: CALL } } }, { admin: false, events: [started(1, USER.id)] });
  expect(await screen.findByRole("button", { name: "End call" })).toBeVisible();
});

// #1070: calls are off for the launch. A server without the meeting bot answers 404 to every route of calls.
const CALLS_OFF: { status: number; body: unknown } = {
  status: 404,
  body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" },
};

// fails if: a Room that had calls shows Meetings, its call's card, the band or "Add agent to call" without the meeting bot
it("a Room that had calls shows nothing of calls on a server without the meeting bot", async () => {
  const { api } = openRoom(
    { [ACTIVE]: CALLS_OFF, [`${ROOM_URL}/calls`]: CALLS_OFF },
    { admin: false, events: [started(1, OTHER_USER), ended(2)] },
  );
  await waitFor(() => expect(api.requests).toContain(`GET ${ACTIVE}`));
  await act(async () => undefined);
  expect(screen.queryByRole("button", { name: "Meetings" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Call" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add agent to call" })).toBeNull();
  expect(screen.queryByRole("button", { name: /Open in Meetings/ })).toBeNull();
});
