import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #1158 (ADR-0071, amended): a run a person stopped offers "Try again" on the stop's own line ("Ada stopped Atlas."),
// to the same people as a failed run's line (#233), as the API says; it has no line of its own nor Dismiss.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const BEA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b5",
  name: "Bea Ortiz",
  email: "bea@example.com",
  photoVersion: null,
};
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ROOM = {
  id: ROOM_ID,
  name: "General",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA.id, name: BEA.name, role: "member" as const },
  ],
  agents: [{ agentId: ATLAS, name: "Atlas", archived: false }],
};

const eventId = (seq: number) => `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`;
const at = "2026-10-02T10:00:00.000Z";
const request = {
  seq: 1,
  eventId: eventId(1),
  type: "message.posted",
  author: { type: "user", id: BEA.id },
  payload: { text: "O Atlas pode resumir os riscos?" },
  createdAt: at,
};
const stopped = {
  seq: 2,
  eventId: eventId(2),
  type: "run.state_changed",
  author: { type: "system" },
  payload: {
    runId: RUN,
    agentId: ATLAS,
    triggerSeq: 1,
    status: "cancelled",
    reason: "stopped",
    requestedBy: BEA.id,
    stoppedBy: ADA.id,
    actions: [],
  },
  createdAt: at,
};
const listed = (canRetry: boolean) => ({
  runs: [
    {
      runId: RUN,
      agentId: ATLAS,
      triggerSeq: 1,
      status: "cancelled",
      reason: "stopped",
      requestedBy: BEA.id,
      canDismiss: false,
      canRetry,
      canSeeRun: false,
      canEditAgent: false,
    },
  ],
});

function roomOf(viewer: typeof ADA, routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch(routes);
  const realtime = fakeRealtime();
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={realtime.realtime}
      room={ROOM}
      workspaceName="Acme"
      user={viewer}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
      onRenamed={() => undefined}
    />,
  );
  return { ...api, live: realtime };
}

/** Once the API's list was read and its answer drawn: what it offers is on screen by then. */
async function listRead(api: ReturnType<typeof roomOf>) {
  await waitFor(() => expect(api.requests).toContain(`GET /api/rooms/${ROOM_ID}/runs/attention`));
  await act(async () => undefined);
}

const stopLine = async () => {
  await screen.findByText("Ada Lovelace stopped Atlas.");
  return screen.getByRole("note");
};

// fails if: after Stop the Room offers who asked no Try again, or Try again does not ask the API once for the run
// again, or the button stays once the new run is on its way; or the stopped run gets a line of its own or Dismiss
it("who asked sees Try again on the stop's line, which asks the API once for the run again and goes", async () => {
  const api = roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, stopped], lastSeq: 2 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: { status: 200, body: listed(true) },
    [`POST /api/rooms/${ROOM_ID}/runs/${RUN}/retry`]: {
      status: 201,
      body: { runId: "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d9" },
    },
  });

  const button = await within(await stopLine()).findByRole("button", { name: "Try again" });
  expect(screen.queryByRole("status", { name: "Atlas needs attention" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  fireEvent.click(button);
  fireEvent.click(button);

  await waitFor(async () => expect(within(await stopLine()).queryByRole("button", { name: "Try again" })).toBeNull());
  expect(screen.getByText("Ada Lovelace stopped Atlas.")).toBeVisible();
  expect(api.requests.filter((call) => call.endsWith("/retry"))).toEqual([
    `POST /api/rooms/${ROOM_ID}/runs/${RUN}/retry`,
  ]);
});

// fails if: the stop's line offers Try again to whom the API does not allow it (a member who did not ask)
it("the stop's line offers no Try again where the API does not allow it", async () => {
  const api = roomOf(ADA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, stopped], lastSeq: 2 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: { status: 200, body: listed(false) },
  });

  const line = await stopLine();
  await listRead(api);

  expect(within(line).queryByRole("button", { name: "Try again" })).toBeNull();
});

// fails if: a Try again that fails takes the button away for good, or puts it back without a word (#485)
it("a Try again that fails keeps the button and says it did not go through", async () => {
  roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, stopped], lastSeq: 2 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: { status: 200, body: listed(true) },
    [`POST /api/rooms/${ROOM_ID}/runs/${RUN}/retry`]: {
      status: 500,
      body: { type: "about:blank", title: "Internal Server Error", status: 500, code: "internal" },
    },
  });

  fireEvent.click(await within(await stopLine()).findByRole("button", { name: "Try again" }));

  expect(await screen.findByText("Couldn't try this again. Try again in a moment.")).toBeVisible();
  expect(within(await stopLine()).getByRole("button", { name: "Try again" })).toBeVisible();
});

// fails if: the stopped run someone else already tried again, which reaches the Room as its queued event, still
// offers Try again
it("a run launched again in the log takes Try again away from the stop it repeats", async () => {
  const retried = {
    seq: 3,
    eventId: eventId(3),
    type: "run.state_changed",
    author: { type: "system" },
    payload: {
      runId: "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d9",
      agentId: ATLAS,
      triggerSeq: 1,
      status: "queued",
      retryOf: RUN,
    },
    createdAt: at,
  };
  const api = roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, stopped, retried], lastSeq: 3 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: { status: 200, body: listed(true) },
  });

  const line = await stopLine();
  await listRead(api);

  expect(within(line).queryByRole("button", { name: "Try again" })).toBeNull();
});

// fails if: a line whose Try again the API withheld while another run was at work (ADR-0097, a personal conversation)
// stays without it once that run ends, until the Room is opened again (#1158 review)
it("a run that ends while the Room is open asks the API again for a withheld Try again", async () => {
  const other = (seq: number, status: "working" | "done") => ({
    seq,
    eventId: eventId(seq),
    type: "run.state_changed",
    author: { type: "system" },
    payload: { runId: "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d7", agentId: ATLAS, triggerSeq: 1, status },
    createdAt: at,
  });
  const api = roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: {
      status: 200,
      body: { events: [request, stopped, other(3, "working")], lastSeq: 3 },
    },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: [
      { status: 200, body: listed(false) },
      { status: 200, body: listed(true) },
    ],
  });
  await stopLine();
  await listRead(api);
  expect(within(await stopLine()).queryByRole("button", { name: "Try again" })).toBeNull();
  await waitFor(() => expect(api.live.opened).toHaveLength(1));

  await act(async () => api.live.latest().emit("room.event", { roomId: ROOM_ID, event: other(4, "done") }));

  expect(await within(await stopLine()).findByRole("button", { name: "Try again" })).toBeVisible();
  expect(api.requests.filter((call) => call.endsWith("/runs/attention"))).toHaveLength(2);
});

// fails if: a withheld Try again is asked again only when the run at work was seen working, which may be on an older
// page of the log than the one loaded: its end alone must ask the API again (#1158, second review)
it("a run that ends while the Room is open asks again even when its start is on a page not loaded", async () => {
  // Its working state, older, is not among the events the Room loaded.
  const done = {
    seq: 3,
    eventId: eventId(3),
    type: "run.state_changed",
    author: { type: "system" },
    payload: { runId: "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d7", agentId: ATLAS, triggerSeq: 1, status: "done" },
    createdAt: at,
  };
  const api = roomOf(BEA, {
    [`/api/rooms/${ROOM_ID}/events`]: { status: 200, body: { events: [request, stopped], lastSeq: 2 } },
    [`/api/rooms/${ROOM_ID}/runs/attention`]: [
      { status: 200, body: listed(false) },
      { status: 200, body: listed(true) },
    ],
  });
  await stopLine();
  await listRead(api);
  expect(api.requests.filter((call) => call.endsWith("/runs/attention"))).toHaveLength(1);
  await waitFor(() => expect(api.live.opened).toHaveLength(1));

  await act(async () => api.live.latest().emit("room.event", { roomId: ROOM_ID, event: done }));

  expect(await within(await stopLine()).findByRole("button", { name: "Try again" })).toBeVisible();
  expect(api.requests.filter((call) => call.endsWith("/runs/attention"))).toHaveLength(2);
});
