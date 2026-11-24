import { RoomEvent } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { applyAppStyles } from "@/testing/styles.ts";
import { RoomView } from "./room-view.tsx";

const USER = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ana Souza",
  email: "ana@example.com",
  photoVersion: null,
};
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

async function open(
  events: unknown[],
  reader: boolean | "suspended" = false,
  routes: Parameters<typeof fakeApiFetch>[0] = {},
) {
  const stored = RoomEvent.array().parse(events);
  const reactionSeqs = stored
    .filter((event) => event.type === "message.posted")
    .map((event) => event.seq)
    .join(",");
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM}/reactions?seqs=${reactionSeqs}`]: {
      status: 200,
      body: { lastSeq: stored.at(-1)?.seq ?? 0, reactions: [] },
    },
    [`/api/rooms/${ROOM}/events`]: { status: 200, body: { events, lastSeq: events.length } },
    ...routes,
  });
  const live = fakeRealtime();
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={{
        id: ROOM,
        name: "launch-plan",
        createdAt,
        members:
          reader === true
            ? []
            : [
                {
                  userId: USER.id,
                  name: USER.name,
                  role: "member",
                  status: reader === "suspended" ? "suspended" : "active",
                },
              ],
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

const workingLine = () => screen.queryByRole("status", { name: "Agents working" });

// fails if: a run's state enters the bubble, Queued leaves its message, or the working line stays after the run
it("a queued mention says so under its bubble, then works in the line below the conversation, and ends", async () => {
  const { source } = await open([request, state(2, "queued")]);
  const text = await screen.findByTestId("message-text");
  const bubble = text.closest("article");
  if (!bubble) throw new Error("Missing request bubble");
  expect(within(bubble).getByText("Queued", { exact: true })).toBeVisible();
  expect(text).not.toContainElement(within(bubble).getByText("Queued", { exact: true }));
  expect(text.parentElement).not.toContainElement(within(bubble).getByText("Queued", { exact: true }));
  expect(workingLine()).toBeNull();

  act(() => source.emit("room.event", { roomId: ROOM, event: state(3, "working") }));
  await waitFor(() => expect(workingLine()).toHaveTextContent("Atlas is working"));
  expect(within(bubble).queryByText("Queued", { exact: true })).toBeNull();
  expect(within(bubble).queryByRole("button", { name: "Stop" })).toBeNull();
  expect(bubble).not.toContainElement(workingLine());
  expect(within(workingLine() ?? document.body).getByRole("button", { name: "Stop" })).toBeVisible();

  act(() => source.emit("room.event", { roomId: ROOM, event: state(4, "done") }));
  await waitFor(() => expect(workingLine()).toBeNull());
});

// fails if (review of #801): a retried run, with the agent and the trigger of the one that failed, loses its working line
// and its Stop to that failed run, the first of the two
it("a Room's retried run keeps its line and its Stop", async () => {
  const RETRY = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2";
  const failed = { ...state(2, "failed"), payload: { ...state(2, "failed").payload, requestedBy: USER.id } };
  const retried = (seq: number, status: string) => {
    const event = state(seq, status);
    return { ...event, payload: { ...event.payload, runId: RETRY, ...(status === "queued" && { retryOf: RUN }) } };
  };
  await open([request, failed, retried(3, "queued"), retried(4, "working")]);
  await screen.findByTestId("message-text");
  const line = await screen.findByRole("status", { name: "Agents working" });
  expect(within(line).getByRole("button", { name: "Stop" })).toBeVisible();
});

// fails if: the line's place is not held before the agent works, so its arrival pushes the message up
it("the working line takes the place the conversation already holds for it", async () => {
  applyAppStyles();
  const { source } = await open([request]);
  await screen.findByTestId("message-text");
  const slot = document.querySelector("[data-working-slot]");
  expect(slot).toBeInTheDocument();
  expect(getComputedStyle(slot ?? document.body).minHeight).toBe("calc(var(--spacing) * 8)");
  expect(getComputedStyle(slot ?? document.body).flexShrink).toBe("0");
  expect(slot).toBeEmptyDOMElement();

  act(() => source.emit("room.event", { roomId: ROOM, event: state(2, "working") }));
  await waitFor(() => expect(slot).toContainElement(workingLine()));
});

// fails if: waiting_for_run loses the target agent, or says it in a second place
it("a live wait names the other agent in the working line, once", async () => {
  const { source } = await open([request, state(2, "working")]);
  act(() =>
    source.emit("room.typing", {
      roomId: ROOM,
      typing: [{ type: "agent", id: AGENT, step: { kind: "waiting_for_run", agentId: AGENT, elapsedMs: 1000 } }],
    }),
  );
  await waitFor(() => expect(workingLine()).toHaveTextContent(/^AT\s*Atlas is waiting for @AtlasStop$/));
  act(() => source.emit("room.typing", { roomId: ROOM, typing: [{ type: "agent", id: AGENT }] }));
  expect(workingLine()).toHaveTextContent(/^AT\s*Atlas is writing…Stop$/);
});

// fails if: with two agents mentioned, Queued does not say which of them waits, though only one is queued
it("Queued names its agent when the message mentions several", async () => {
  const other = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e9";
  await open([
    {
      ...request,
      payload: {
        ...request.payload,
        mentions: [
          { type: "agent", id: AGENT },
          { type: "agent", id: other },
        ],
      },
    },
    state(2, "queued"),
  ]);
  const queued = await screen.findByText("Queued", { exact: true });
  expect(queued.parentElement).toHaveTextContent(/^Atlas\s*Queued/);
});

// fails if: the name shows with one agent asked, where the message already says whose run waits; a person mentioned
// beside the agent does not count
it.each([
  ["one agent", request.payload.mentions],
  ["one agent and a person", [...request.payload.mentions, { type: "user", id: USER.id }]],
])("Queued names no agent with %s mentioned", async (_, mentions) => {
  await open([{ ...request, payload: { ...request.payload, mentions } }, state(2, "queued")]);
  const queued = await screen.findByText("Queued", { exact: true });
  expect(queued.parentElement).toHaveTextContent(/^Queued/);
  expect(queued.previousElementSibling?.tagName.toLowerCase()).toBe("svg");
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
  fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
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
      screen.getByText(
        { queued: "Queued", working: "is working", awaiting_approval: "is awaiting approval" }[status] ?? "",
      ),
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
it("a run at work has its line and a run still waiting says Queued under its message, once each", async () => {
  const another = {
    ...state(3, "queued"),
    payload: { runId: "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2", agentId: AGENT, triggerSeq: 1, status: "queued" },
  };
  const { source } = await open([request, state(2, "working"), another]);
  act(() => source.emit("room.typing", { roomId: ROOM, typing: [{ type: "agent", id: AGENT }] }));
  expect(screen.getByRole("status", { name: "Agents working" })).toHaveTextContent(/^AT\s*Atlas is writing…Stop$/);
  expect(screen.getAllByText("Queued", { exact: true })).toHaveLength(1);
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

// fails if: removing A makes B inherit A's pending state or prevents B's independent stop request.
it("a pending queue removal does not submit or block another run's Stop dialog", async () => {
  const secondRun = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2";
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = await open(
    [
      request,
      state(2, "queued"),
      { ...request, seq: 3, eventId: eventId(3), payload: { ...request.payload, text: "@Atlas another request" } },
      { ...state(4, "working"), payload: { runId: secondRun, agentId: AGENT, triggerSeq: 3, status: "working" } },
    ],
    false,
    {
      [`POST /api/rooms/${ROOM}/runs/${RUN}/stop`]: held.promise,
      [`POST /api/rooms/${ROOM}/runs/${secondRun}/stop`]: { status: 202, body: { outcome: "stopped" } },
    },
  );
  try {
    fireEvent.click(await screen.findByRole("button", { name: "Remove from queue" }));
    await waitFor(() => expect(api.bodies).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(within(dialog).queryByRole("status")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
    await waitFor(() =>
      expect(api.requests.filter((call) => call.includes("/stop"))).toEqual([
        `POST /api/rooms/${ROOM}/runs/${RUN}/stop`,
        `POST /api/rooms/${ROOM}/runs/${secondRun}/stop`,
      ]),
    );
  } finally {
    await act(async () => held.resolve({ status: 200, body: { outcome: "removed_from_queue" } }));
  }
});

// fails if: a partial log supplies the queue size instead of the server's refusal limit.
it("a full queue reports the server limit with only one waiting request loaded", async () => {
  await open([request, state(2, "queued")], false, {
    [`POST /api/rooms/${ROOM}/messages`]: {
      status: 409,
      body: {
        type: "about:blank",
        title: "Agent queue full",
        status: 409,
        code: "agent_queue_full",
        detail: "This agent already has the most requests waiting here. Try again when one finishes.",
        mention: { type: "agent", id: AGENT },
        queueLimit: 5,
      },
    },
  });
  await screen.findByText("Queued", { exact: true });
  const box = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(box, { target: { value: "@Atlas keep this request" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() =>
    expect(screen.queryByRole("alert")).toHaveTextContent(
      "Atlas already has 5 requests waiting here. Try again when one finishes.",
    ),
  );
  expect(box).toHaveValue("@Atlas keep this request");
  expect(screen.getAllByRole("article")).toHaveLength(1);
});

// fails if: requests to the same agent share the first matching run rather than their own trigger seq.
it("each request to the same agent sends its gesture to its own run", async () => {
  const secondRun = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3e2";
  const { api } = await open(
    [
      request,
      state(2, "working"),
      { ...request, seq: 3, eventId: eventId(3), payload: { ...request.payload, text: "@Atlas second request" } },
      { ...state(4, "queued"), payload: { runId: secondRun, agentId: AGENT, triggerSeq: 3, status: "queued" } },
    ],
    false,
    {
      [`POST /api/rooms/${ROOM}/runs/${RUN}/stop`]: { status: 202, body: { outcome: "stopped" } },
      [`POST /api/rooms/${ROOM}/runs/${secondRun}/stop`]: { status: 200, body: { outcome: "removed_from_queue" } },
    },
  );
  const [first, second] = await screen.findAllByRole("article");
  if (!first || !second) throw new Error("Missing request bubbles");
  expect(within(first).queryByRole("button", { name: "Remove from queue" })).toBeNull();
  expect(within(second).queryByRole("button", { name: "Stop" })).toBeNull();
  fireEvent.click(within(second).getByRole("button", { name: "Remove from queue" }));
  await waitFor(() =>
    expect(api.requests.filter((call) => call.includes("/stop"))).toEqual([
      `POST /api/rooms/${ROOM}/runs/${secondRun}/stop`,
    ]),
  );
  fireEvent.click(within(workingLine() ?? document.body).getByRole("button", { name: "Stop" }));
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Stop" }));
  await waitFor(() =>
    expect(api.requests.filter((call) => call.includes("/stop"))).toEqual([
      `POST /api/rooms/${ROOM}/runs/${secondRun}/stop`,
      `POST /api/rooms/${ROOM}/runs/${RUN}/stop`,
    ]),
  );
});

// fails if: membership alone grants destructive gestures to a suspended member.
it.each(["queued", "working", "awaiting_approval"])(
  "a suspended member sees %s without Stop or Remove from queue",
  async (status) => {
    await open([request, state(2, status)], "suspended");
    expect(
      await screen.findByText(
        { queued: "Queued", working: "is working", awaiting_approval: "is awaiting approval" }[status] ?? "",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove from queue" })).toBeNull();
  },
);

// fails if: the submitting Stop button changes its approved label or loses its spinner.
it("Stop keeps its label and spinner while the stop is pending", async () => {
  await open([request, state(2, "working")], false, {
    [`POST /api/rooms/${ROOM}/runs/${RUN}/stop`]: { status: 202, body: { outcome: "stopped" } },
  });
  fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
  const dialog = screen.getByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Stop" }));
  const button = within(dialog).queryByRole("button", { name: "Stop" });
  expect(button).toBeDisabled();
  expect(button?.querySelector('[data-slot="spinner"]')).toBeInTheDocument();
});
