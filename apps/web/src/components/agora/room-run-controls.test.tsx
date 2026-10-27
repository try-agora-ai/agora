import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

const USER = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ana Souza", email: "ana@example.com" };
const AGENT = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e1";
const createdAt = "2026-10-02T10:00:00.000Z";
const eventId = (seq: number) => `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`;
const request = {
  seq: 1,
  eventId: eventId(1),
  type: "message.posted",
  author: { type: "user", id: USER.id },
  payload: {
    text: "@Atlas summarize",
    mentions: [{ type: "agent", id: AGENT }],
    mentionSpans: [{ start: 0, end: 6, type: "agent", id: AGENT }],
  },
  createdAt,
};
const state = (seq: number, status: string) => ({
  seq,
  eventId: eventId(seq),
  type: "run.state_changed",
  author: { type: "system" },
  payload: { runId: RUN, agentId: AGENT, triggerSeq: 1, status },
  createdAt,
});

async function open(events: unknown[], reader = false, routes: Parameters<typeof fakeApiFetch>[0] = {}) {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM}/events`]: { status: 200, body: { events, lastSeq: events.length } },
    ...routes,
  });
  const live = fakeRealtime();
  render(
    <RoomView
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={{
        id: ROOM,
        name: "launch-plan",
        createdAt,
        members: reader ? [] : [{ userId: USER.id, name: USER.name, role: "member", status: "active" }],
        agents: [{ agentId: AGENT, name: "Atlas", archived: false }],
      }}
      user={USER}
      workspaceName="Acme"
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  return { source, api };
}

// fails if: queued requests have no label next to their mention, or terminal states leave stale labels behind.
it("a queued mention becomes working live and loses its label when done", async () => {
  const { source } = await open([request, state(2, "queued")]);
  const bubble = (await screen.findByTestId("message-text")).closest("article");
  if (!bubble) throw new Error("Missing request bubble");
  expect(within(bubble).getByText("Queued", { exact: true })).toBeVisible();
  act(() => source.emit("room.event", { roomId: ROOM, event: state(3, "working") }));
  await waitFor(() => expect(within(bubble).getByText("Working", { exact: true })).toBeVisible());
  act(() => source.emit("room.event", { roomId: ROOM, event: state(4, "done") }));
  await waitFor(() => expect(within(bubble).queryByText("Working", { exact: true })).toBeNull());
});

// fails if: waiting_for_run loses the target agent or never reaches the mention and the shared working line.
it("a live wait names the other agent beside the mention and in the working line", async () => {
  const { source } = await open([request, state(2, "working")]);
  act(() =>
    source.emit("room.typing", {
      roomId: ROOM,
      typing: [{ type: "agent", id: AGENT, step: { kind: "waiting_for_run", agentId: AGENT, elapsedMs: 1000 } }],
    }),
  );
  expect(await screen.findByText("Waiting for @Atlas", { exact: true })).toBeVisible();
  expect(screen.getByRole("status", { name: "Agents working" })).toHaveTextContent(
    "Atlas is working · Atlas is waiting for @Atlas",
  );
  act(() => source.emit("room.typing", { roomId: ROOM, typing: [{ type: "agent", id: AGENT }] }));
  expect(screen.queryByText("Waiting for @Atlas", { exact: true })).toBeNull();
  expect(screen.getByText("Working", { exact: true })).toBeVisible();
});

// fails if: a recoverable cap refusal leaves the optimistic message sending or says the agent left the Room.
it("a full queue returns the draft with the queue explanation", async () => {
  await open([], false, {
    [`POST /api/rooms/${ROOM}/messages`]: {
      status: 409,
      body: {
        type: "about:blank",
        title: "Agent queue full",
        status: 409,
        code: "agent_queue_full",
        detail: "This agent already has the most requests waiting here. Try again when one finishes.",
        mention: { type: "agent", id: AGENT },
      },
    },
  });
  const box = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(box, { target: { value: "@Atlas keep this request" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(box).toHaveValue("@Atlas keep this request"));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "This agent already has the most requests waiting here. Try again when one finishes.",
  );
  expect(screen.queryByRole("article")).toBeNull();
});

// fails if: a member cannot stop another person's work, confirmation posts twice, or accepting the stop closes before it finishes.
it("an active member confirms Stop once and waits for the live stopped event", async () => {
  const stopped = {
    ...state(3, "cancelled"),
    payload: {
      runId: RUN,
      agentId: AGENT,
      triggerSeq: 1,
      status: "cancelled",
      reason: "stopped",
      requestedBy: USER.id,
      stoppedBy: USER.id,
      actions: [],
    },
  };
  const { source, api } = await open([request, state(2, "working")], false, {
    [`POST /api/rooms/${ROOM}/runs/${RUN}/stop`]: { status: 202, body: { outcome: "stopped" } },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
  const dialog = screen.getByRole("alertdialog", { name: "Stop Atlas?" });
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus();
  expect(api.bodies).toEqual([]);
  fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Stopping…" }));
  await waitFor(() => expect(api.bodies).toEqual([{ eventId: expect.stringMatching(/^[0-9a-f-]{36}$/) }]));
  expect(dialog).toHaveTextContent("An action already running in another Tool finishes first.");
  expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
  act(() => source.emit("room.event", { roomId: ROOM, event: stopped }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(screen.getByRole("note")).toHaveTextContent("Ana Souza stopped Atlas.");
  expect(screen.getByRole("note")).toHaveTextContent("Nothing had been done in other Tools.");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

// fails if: the queue gesture asks for confirmation, targets the wrong run, or omits who removed the request.
it("Remove from queue sends immediately and the live log names who removed it", async () => {
  const { api, source } = await open([request, state(2, "queued")], false, {
    [`POST /api/rooms/${ROOM}/runs/${RUN}/stop`]: { status: 200, body: { outcome: "removed_from_queue" } },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Remove from queue" }));
  await waitFor(() => expect(api.bodies).toHaveLength(1));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  act(() =>
    source.emit("room.event", {
      roomId: ROOM,
      event: {
        ...state(3, "cancelled"),
        payload: {
          runId: RUN,
          agentId: AGENT,
          triggerSeq: 1,
          status: "cancelled",
          reason: "removed_from_queue",
          requestedBy: USER.id,
          stoppedBy: USER.id,
        },
      },
    }),
  );
  expect(await screen.findByRole("note")).toHaveTextContent("Ana Souza removed the request to Atlas from the queue.");
  expect(screen.queryByRole("button", { name: "Remove from queue" })).toBeNull();
});

// fails if: an Owner reading without membership receives a destructive gesture or loses the run's state.
it.each(["queued", "working", "awaiting_approval"])(
  "a reader sees %s without Stop or Remove from queue",
  async (status) => {
    await open([request, state(2, status)], true);
    await screen.findByRole("button", { name: "Join Room" });
    expect(
      screen.getByText({ queued: "Queued", working: "Working", awaiting_approval: "Awaiting approval" }[status] ?? ""),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove from queue" })).toBeNull();
  },
);

// fails if: a stopped run loses any executed action or exposes arguments/results instead of their operation names.
it("a stop lists every executed action without offering a retry", async () => {
  await open([
    request,
    {
      ...state(2, "cancelled"),
      payload: {
        runId: RUN,
        agentId: AGENT,
        triggerSeq: 1,
        status: "cancelled",
        reason: "stopped",
        requestedBy: USER.id,
        stoppedBy: USER.id,
        actions: [
          {
            approvalId: "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1",
            toolName: "Linear",
            operation: "create_issue",
          },
          {
            approvalId: "approval_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f2",
            toolName: "Tracker",
            operation: "update_status",
          },
        ],
      },
    },
  ]);
  const note = await screen.findByRole("note");
  expect(note).toHaveTextContent("Created an issue in Linear");
  expect(note).toHaveTextContent("update_status in Tracker");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

// fails if: the quote counts system/run events as newer messages or misses messages between the request and reply.
it("the reply quote counts only intervening messages and leads back to its request", async () => {
  const later = { ...request, seq: 3, eventId: eventId(3), payload: { text: "A newer message" } };
  const answer = {
    ...request,
    seq: 5,
    eventId: eventId(5),
    author: { type: "agent", id: AGENT },
    payload: { text: "The answer", replyToSeq: 1 },
  };
  await open([request, state(2, "working"), later, state(4, "done"), answer]);
  const quote = await screen.findByRole("button", { name: /^Go to the request of Ana Souza/ });
  expect(quote).toHaveTextContent("· 1 newer message");
});

// fails if: a quote counts only the loaded history page and undercounts a conversation that moved while a run worked.
it("the quote counts messages across an unloaded history page without scrolling", async () => {
  const events = Array.from({ length: 8 }, (_, index) => ({
    ...request,
    seq: index + 2,
    eventId: eventId(index + 2),
    payload: { text: `Later ${index + 2}` },
  }));
  const answer = {
    ...request,
    seq: 10,
    eventId: eventId(10),
    author: { type: "agent", id: AGENT },
    payload: { text: "The answer", replyToSeq: 1 },
  };
  await open([events[7], answer], false, {
    [`/api/rooms/${ROOM}/events?after=0&limit=1`]: { status: 200, body: { events: [request], lastSeq: 10 } },
    [`/api/rooms/${ROOM}/events?after=1&before=10&limit=200`]: { status: 200, body: { events, lastSeq: 10 } },
  });
  const quote = await screen.findByRole("button", { name: /^Go to the request of Ana Souza/ });
  await waitFor(() => expect(quote).toHaveTextContent("· 8 newer messages"));
});

// fails if: a waiting request is invisible in the shared working summary even though its agent is already busy.
it("the working summary counts queued requests without counting approval waits", async () => {
  const another = {
    ...state(3, "queued"),
    payload: { runId: "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2", agentId: AGENT, triggerSeq: 1, status: "queued" },
  };
  const { source } = await open([request, state(2, "working"), another]);
  act(() => source.emit("room.typing", { roomId: ROOM, typing: [{ type: "agent", id: AGENT }] }));
  expect(screen.getByRole("status", { name: "Agents working" })).toHaveTextContent("Atlas is working · 1 waiting");
});

// fails if: too_many_agents without a mention is mistaken for an unexpected response and keeps retrying a refused message.
it("too many agents returns all mentions to the editable composer with its correction", async () => {
  await open([], false, {
    [`POST /api/rooms/${ROOM}/messages`]: {
      status: 409,
      body: {
        type: "about:blank",
        title: "Too many agents",
        status: 409,
        code: "too_many_agents",
        detail: "Mention up to 3 agents in one message.",
      },
    },
  });
  const box = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(box, { target: { value: "@Atlas keep these mentions" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(box).toHaveValue("@Atlas keep these mentions"));
  expect(screen.getByRole("alert")).toHaveTextContent("Mention up to 3 agents in one message.");
  expect(screen.queryByRole("article")).toBeNull();
});

// fails if: a lost stop response makes the next attempt a new request instead of resending the original eventId.
it("retrying Stop after a network failure keeps its eventId", async () => {
  const { api } = await open([request, state(2, "working")], false, {
    [`POST /api/rooms/${ROOM}/runs/${RUN}/stop`]: [
      new TypeError("Network unavailable"),
      { status: 202, body: { outcome: "stopped" } },
    ],
  });
  fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
  const dialog = screen.getByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
  expect(await within(dialog).findByRole("alert")).toHaveTextContent("Could not reach Agora.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
  await waitFor(() => expect(api.bodies).toHaveLength(2));
  expect(api.bodies[1]).toEqual(api.bodies[0]);
});

// fails if: the live stop succeeds before a lost HTTP response and the late failure invents an error afterwards.
it("the stopped event wins over a late failed Stop response", async () => {
  const held = Promise.withResolvers<Error>();
  const { source, api } = await open([request, state(2, "working")], false, {
    [`POST /api/rooms/${ROOM}/runs/${RUN}/stop`]: held.promise,
  });
  fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Stop" }));
  await waitFor(() => expect(api.bodies).toHaveLength(1));
  act(() =>
    source.emit("room.event", {
      roomId: ROOM,
      event: {
        ...state(3, "cancelled"),
        payload: {
          runId: RUN,
          agentId: AGENT,
          triggerSeq: 1,
          status: "cancelled",
          reason: "stopped",
          requestedBy: USER.id,
          stoppedBy: USER.id,
          actions: [],
        },
      },
    }),
  );
  await screen.findByRole("note");
  await act(async () => held.resolve(new TypeError("Lost response")));
  expect(screen.queryByRole("alert")).toBeNull();
});
