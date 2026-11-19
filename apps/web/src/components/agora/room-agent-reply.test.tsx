import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #19: the Room while an agent works (one line, nothing in the log) and its reply, entered whole at the end with the
// quote of the request.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const BEA_ID = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const IRIS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
const NOVA = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3";
const FORMER_ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d4";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ROOM = {
  id: ROOM_ID,
  name: "Product launch",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA_ID, name: "Bea Souza", role: "member" as const },
  ],
  agents: [
    { agentId: ATLAS, name: "Atlas", archived: false },
    { agentId: IRIS, name: "Iris", archived: false },
    { agentId: NOVA, name: "Nova", archived: false },
    { agentId: FORMER_ATLAS, name: "Atlas", archived: true },
  ],
};
const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const MESSAGES = `POST /api/rooms/${ROOM_ID}/messages`;

const eventId = (seq: number) => `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`;
const message = (seq: number, author: string, text: string) => ({
  seq,
  eventId: eventId(seq),
  type: "message.posted",
  author: { type: "user", id: author },
  payload: { text },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const reply = (seq: number, agentId: string, text: string, replyToSeq: number) => ({
  seq,
  eventId: eventId(seq),
  type: "message.posted",
  author: { type: "agent", id: agentId },
  payload: { text, replyToSeq },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const page = (events: unknown[], lastSeq: number) => ({ status: 200, body: { events, lastSeq } });

// jsdom lays nothing out: what the conversation scrolls to is recorded instead.
const scrolledTo: Element[] = [];
beforeEach(() => {
  scrolledTo.length = 0;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolledTo.push(this);
  };
});
afterEach(() => {
  vi.useRealTimers();
});

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0], user = ADA) {
  const api = fakeApiFetch(routes);
  const live = fakeRealtime();
  const { unmount } = render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={ROOM}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return { live, api, unmount };
}

async function connected(live: ReturnType<typeof fakeRealtime>) {
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  return source;
}

const working = (source: ReturnType<typeof fakeRealtime>["opened"][number], authors: Array<[string, string]>) =>
  act(() => source.emit("room.typing", { roomId: ROOM_ID, typing: authors.map(([type, id]) => ({ type, id })) }));
const workingLine = () => screen.queryByRole("status", { name: "Agents working" });
const lines = () =>
  Array.from(workingLine()?.querySelectorAll("[data-run]") ?? [], (row) => row.querySelector("p")?.textContent);
const typingLine = () => screen.queryByRole("status", { name: "Typing" });

// fails if: the agents working are not one line in the conversation, put together, apart from the people typing; or
// the line stays once they are done
it("one line after the conversation names the agents writing, apart from the people typing, and goes when they end", async () => {
  const { live } = renderRoom({ [EVENTS]: page([message(1, ADA.id, "@Atlas sum it up")], 1) });
  const source = await connected(live);
  await screen.findByText("@Atlas sum it up");

  working(source, [["agent", ATLAS]]);
  expect(workingLine()).toHaveTextContent("Atlas is writing…");
  expect(
    within(screen.getByRole("log", { name: "Conversation" })).getByRole("status", { name: "Agents working" }),
  ).toBe(workingLine());
  working(source, [
    ["user", BEA_ID],
    ["agent", ATLAS],
    ["agent", IRIS],
  ]);
  expect(lines()).toEqual(["Atlas is writing…", "Iris is writing…"]);
  expect(typingLine()).toHaveTextContent("Bea Souza is typing…");
  working(source, [
    ["agent", ATLAS],
    ["agent", IRIS],
    ["agent", NOVA],
  ]);
  expect(lines()).toEqual(["Atlas is writing…", "Iris is writing…", "Nova is writing…"]);
  expect(typingLine()).toBeNull();
  working(source, [["agent", IRIS]]);
  expect(workingLine()).toHaveTextContent("Iris is writing…");
  working(source, []);

  expect(workingLine()).toBeNull();
});

// fails if: the line does not say the agent searches the Library while its run does, with the time counting on from
// what the server said, or keeps saying it once the agent writes again, or one agent's step names several (#320)
it("while an agent searches the Library the line says so with the time, and goes back to writing after", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  const { live } = renderRoom({ [EVENTS]: page([message(1, ADA.id, "@Atlas sum it up")], 1) });
  const source = await connected(live);
  await screen.findByText("@Atlas sum it up");
  const searching = (elapsedMs: number, others: string[] = []) =>
    act(() =>
      source.emit("room.typing", {
        roomId: ROOM_ID,
        typing: [
          { type: "agent", id: ATLAS, step: { kind: "searching_library", elapsedMs } },
          ...others.map((id) => ({ type: "agent", id })),
        ],
      }),
    );

  searching(18_000);
  expect(workingLine()).toHaveTextContent("Atlas is searching the Library · 0:18");
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(workingLine()).toHaveTextContent("Atlas is searching the Library · 0:20");
  searching(65_000);
  expect(workingLine()).toHaveTextContent("Atlas is searching the Library · 1:05");
  searching(3_000, [IRIS]);
  expect(lines()).toEqual(["Atlas is searching the Library · 1:05", "Iris is writing…"]);
  working(source, [["agent", ATLAS]]);
  expect(lines()).toEqual(["Atlas is writing…"]);
});

// fails if: the line does not say what the run does at each step of the model and the gate, with each step's time
// counting every second from its own start (#522)
it("the line says the agent thinks, writes, checks its answer and writes it again, each counting every second", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  const { live } = renderRoom({ [EVENTS]: page([message(1, ADA.id, "@Atlas sum it up")], 1) });
  const source = await connected(live);
  await screen.findByText("@Atlas sum it up");
  const step = (kind: string) =>
    act(() =>
      source.emit("room.typing", {
        roomId: ROOM_ID,
        typing: [{ type: "agent", id: ATLAS, step: { kind, elapsedMs: 0 } }],
      }),
    );
  const seconds = async (count: number, text: string) => {
    for (let second = 0; second <= count; second++) {
      expect(workingLine()).toHaveTextContent(`Atlas ${text} · 0:0${second}`);
      if (second < count) await act(() => vi.advanceTimersByTimeAsync(1_000));
    }
  };

  step("waiting_for_model");
  await seconds(3, "is thinking");
  step("writing");
  await seconds(5, "is writing");
  step("checking_reply");
  await seconds(1, "is checking its answer");
  step("writing_again");
  await seconds(2, "is writing it again");
});

// fails if: a wait for another run takes the place of a step with a time of its own on the line (#522)
it("a wait for another run says who it waits for, without a time of its own", async () => {
  const { live } = renderRoom({ [EVENTS]: page([message(1, ADA.id, "@Atlas sum it up")], 1) });
  const source = await connected(live);
  await screen.findByText("@Atlas sum it up");

  act(() =>
    source.emit("room.typing", {
      roomId: ROOM_ID,
      typing: [{ type: "agent", id: ATLAS, step: { kind: "waiting_for_run", agentId: IRIS, elapsedMs: 18_000 } }],
    }),
  );

  expect(lines()).toEqual(["Atlas is waiting for @Iris"]);
});

// fails if: the time of the step starts again from what the server said when the line moves between the conversation
// and above the composer, so it goes back (#320, 1st review of #349)
it("scrolled up while an agent searches, the pinned line keeps the time counted", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  const { live } = renderRoom({ [EVENTS]: page([message(1, ADA.id, "@Atlas sum it up")], 1) });
  const source = await connected(live);
  await screen.findByText("@Atlas sum it up");
  const log = screen.getByRole("log", { name: "Conversation" });
  // jsdom lays nothing out: a conversation 1000 px tall seen through 400 px.
  let scrollTop = 600;
  Object.defineProperty(log, "scrollHeight", { configurable: true, value: 1_000 });
  Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
  Object.defineProperty(log, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
    },
  });
  act(() =>
    source.emit("room.typing", {
      roomId: ROOM_ID,
      typing: [{ type: "agent", id: ATLAS, step: { kind: "searching_library", elapsedMs: 18_000 } }],
    }),
  );
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(workingLine()).toHaveTextContent("Atlas is searching the Library · 0:20");

  scrollTop = 200;
  fireEvent.scroll(log);

  expect(workingLine()).toHaveAttribute("data-placement", "pinned");
  expect(workingLine()).toHaveTextContent("Atlas is searching the Library · 0:20");
});

// fails if: the server sending the same step again, with the time by its clock, starts the time over or makes it jump
// by how late the line arrived (#320, 1st review of #349)
it("the same step sent again keeps the time counted, and a new step counts from what the server said", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  const { live } = renderRoom({ [EVENTS]: page([message(1, ADA.id, "@Atlas sum it up")], 1) });
  const source = await connected(live);
  await screen.findByText("@Atlas sum it up");
  const searching = (elapsedMs: number) =>
    act(() =>
      source.emit("room.typing", {
        roomId: ROOM_ID,
        typing: [{ type: "agent", id: ATLAS, step: { kind: "searching_library", elapsedMs } }],
      }),
    );

  searching(18_000);
  await act(() => vi.advanceTimersByTimeAsync(4_000));
  expect(workingLine()).toHaveTextContent("Atlas is searching the Library · 0:22");
  // A person started typing: the server sends the Room's line again, read 2.5 s late.
  searching(19_500);
  expect(workingLine()).toHaveTextContent("Atlas is searching the Library · 0:22");
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(workingLine()).toHaveTextContent("Atlas is searching the Library · 0:23");
  working(source, [["agent", ATLAS]]);
  searching(1_000);
  expect(workingLine()).toHaveTextContent("Atlas is searching the Library · 0:01");
});

// fails if: two agents with the same name, an archived Atlas still working and the new Atlas, count as one
it("two agents with the same name working are two in the line", async () => {
  const { live } = renderRoom({ [EVENTS]: page([message(1, ADA.id, "@Atlas sum it up")], 1) });
  const source = await connected(live);
  await screen.findByText("@Atlas sum it up");

  working(source, [
    ["agent", FORMER_ATLAS],
    ["agent", ATLAS],
  ]);

  expect(lines()).toEqual(["Atlas is writing…", "Atlas is writing…"]);
});

// fails if: the line does not move above the composer when the conversation is scrolled up, or does not come back
// after the last message at the bottom
it("scrolled up, the line is pinned above the composer; back at the bottom, it follows the last message", async () => {
  const { live } = renderRoom({ [EVENTS]: page([message(1, ADA.id, "@Atlas sum it up")], 1) });
  const source = await connected(live);
  await screen.findByText("@Atlas sum it up");
  const log = screen.getByRole("log", { name: "Conversation" });
  // jsdom lays nothing out: a conversation 1000 px tall seen through 400 px.
  let scrollTop = 600;
  Object.defineProperty(log, "scrollHeight", { configurable: true, value: 1_000 });
  Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
  Object.defineProperty(log, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => {
      scrollTop = value;
    },
  });
  working(source, [["agent", ATLAS]]);

  scrollTop = 200;
  fireEvent.scroll(log);

  expect(workingLine()).toHaveAttribute("data-placement", "pinned");
  expect(within(log).queryByRole("status", { name: "Agents working" })).toBeNull();
  scrollTop = 600;
  fireEvent.scroll(log);
  expect(within(log).getByRole("status", { name: "Agents working" })).toHaveAttribute("data-placement", "inline");
});

// fails if: the line moving above the composer drops the focus of its Stop to the page, where the keys no longer scroll
it("scrolling up from Stop leaves the focus in the conversation, which goes on scrolling", async () => {
  const { live } = renderRoom({
    [EVENTS]: page(
      [
        message(1, ADA.id, "@Atlas sum it up"),
        {
          seq: 2,
          eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000002",
          type: "run.state_changed",
          author: { type: "system" },
          payload: {
            runId: "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1",
            agentId: ATLAS,
            triggerSeq: 1,
            status: "working",
          },
          createdAt: "2026-10-02T10:00:00.000Z",
        },
      ],
      2,
    ),
  });
  await connected(live);
  const stop = await screen.findByRole("button", { name: "Stop" });
  const log = screen.getByRole("log", { name: "Conversation" });
  let scrollTop = 600;
  Object.defineProperties(log, {
    scrollHeight: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 400 },
    scrollTop: { configurable: true, get: () => scrollTop, set: () => undefined },
  });
  stop.focus();
  const focus = vi.spyOn(log, "focus");

  // Still at the end: the line stays, and so does the focus.
  scrollTop = 580;
  fireEvent.scroll(log);
  expect(stop).toHaveFocus();

  scrollTop = 200;
  fireEvent.scroll(log);

  expect(workingLine()).toHaveAttribute("data-placement", "pinned");
  expect(log).toHaveFocus();
  expect(focus).toHaveBeenCalledWith({ preventScroll: true });
});

// fails if: scrolling takes the focus from wherever it is when it is not on the line's Stop
it("scrolling up from elsewhere leaves the focus where it is", async () => {
  renderRoom({ [EVENTS]: page([message(1, ADA.id, "Hello")], 1) });
  const box = await screen.findByRole("textbox", { name: "Message" });
  await screen.findByText("Hello");
  const log = screen.getByRole("log", { name: "Conversation" });
  Object.defineProperties(log, {
    scrollHeight: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 400 },
    scrollTop: { configurable: true, get: () => 200, set: () => undefined },
  });
  box.focus();

  fireEvent.scroll(log);

  expect(box).toHaveFocus();
});

// fails if: a run takes another agent's step, or an agent with no run read yet is lost beside one that has it
it("each agent keeps its own step, with or without a run", async () => {
  const { live } = renderRoom({
    [EVENTS]: page(
      [
        message(1, ADA.id, "@Atlas sum it up"),
        {
          seq: 2,
          eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000002",
          type: "run.state_changed",
          author: { type: "system" },
          payload: {
            runId: "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1",
            agentId: ATLAS,
            triggerSeq: 1,
            status: "working",
          },
          createdAt: "2026-10-02T10:00:00.000Z",
        },
      ],
      2,
    ),
  });
  const source = await connected(live);
  await screen.findByText("@Atlas sum it up");

  act(() =>
    source.emit("room.typing", {
      roomId: ROOM_ID,
      typing: [{ type: "agent", id: IRIS, step: { kind: "waiting_for_model", elapsedMs: 0 } }],
    }),
  );

  expect(lines()).toEqual(["Atlas is working", "Iris is thinking · 0:00"]);
});

// fails if: the composer is blocked while an agent works, or a message sent meanwhile does not go
it("the composer stays enabled while an agent works, and a message sent meanwhile goes to the Room", async () => {
  const { live, api } = renderRoom({
    [EVENTS]: page([message(1, ADA.id, "@Atlas sum it up")], 1),
    [MESSAGES]: { status: 201, body: message(2, ADA.id, "meanwhile") },
  });
  const source = await connected(live);
  working(source, [["agent", ATLAS]]);
  const composer = screen.getByRole("textbox", { name: "Message" });

  expect(composer).toBeEnabled();
  fireEvent.change(composer, { target: { value: "meanwhile" } });
  fireEvent.keyDown(composer, { key: "Enter" });

  await waitFor(() => expect(api.requests).toContain(MESSAGES));
  expect(await screen.findByText("meanwhile")).toBeVisible();
  expect(workingLine()).toHaveTextContent("Atlas is writing…");
});

// fails if: an Owner who reads the Room without being a member does not see that the agent works
it("an Owner who reads the Room without being a member sees the line too", async () => {
  const owner = {
    id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9",
    name: "Olga Owner",
    email: "olga@example.com",
    photoVersion: null,
  };
  const { live } = renderRoom({ [EVENTS]: page([message(1, ADA.id, "@Atlas sum it up")], 1) }, owner);
  const source = await connected(live);
  await screen.findByRole("button", { name: "Join Room" });

  working(source, [["agent", ATLAS]]);

  expect(workingLine()).toHaveTextContent("Atlas is writing…");
});

// fails if: the reply does not show as the agent's message, with its badge and the quote of the request above it
it("the reply shows at the end as the agent's message, with the Agent badge and the quote of who asked and what", async () => {
  const { live } = renderRoom({
    [EVENTS]: page(
      [
        message(1, ADA.id, "@Atlas summarize the launch risks and tell me which one worries you most"),
        message(2, BEA_ID, "meanwhile"),
        reply(5, ATLAS, "Three risks remain.", 1),
      ],
      5,
    ),
  });
  await connected(live);

  const answer = (await screen.findByText("Three risks remain.")).closest("article");
  if (!answer) throw new Error("the reply is not a message");
  const articles = screen.getAllByRole("article");
  expect(articles.at(-1)).toBe(answer);
  expect(within(answer).getByText("Atlas")).toBeVisible();
  expect(within(answer).getByText("Agent")).toBeVisible();
  const quote = within(answer).getByRole("button", { name: /^Go to the request of Ada Lovelace/ });
  expect(quote).toHaveTextContent("Ada Lovelace");
  expect(quote).toHaveTextContent("@Atlas summarize the launch risks and tell me which one worries you most");
});

// fails if: the quote does not lead to the request, or does not mark it, when other messages came in between
it("clicking the quote scrolls to the request and marks it for a moment", async () => {
  const { live } = renderRoom({
    [EVENTS]: page(
      [message(1, ADA.id, "@Atlas sum it up"), message(2, BEA_ID, "meanwhile"), reply(5, ATLAS, "Friday.", 1)],
      5,
    ),
  });
  await connected(live);
  const request = (await screen.findByText("@Atlas sum it up", { selector: "[data-testid=message-text]" })).closest(
    "article",
  );

  fireEvent.click(screen.getByRole("button", { name: /^Go to the request of Ada Lovelace/ }));

  await waitFor(() => expect(scrolledTo).toEqual([request]));
  expect(request).toHaveAttribute("data-highlighted", "true");
  // The mark lasts 1.5 s.
  await waitFor(() => expect(request).not.toHaveAttribute("data-highlighted"), { timeout: 3_000 });
});

// fails if: navigating to a request animates despite reduced motion, or stops animating without that preference
it.each([
  [true, "instant"],
  [false, "smooth"],
] as const)("a quote respects reduced motion (%s) when scrolling to its request", async (reduced, behavior) => {
  const original = window.matchMedia;
  const matchMedia = vi.spyOn(window, "matchMedia");
  const scroll = vi.spyOn(Element.prototype, "scrollIntoView");
  matchMedia.mockImplementation((query) => ({
    ...original(query),
    matches: query === "(prefers-reduced-motion: reduce)" && reduced,
  }));
  try {
    const { live } = renderRoom({
      [EVENTS]: page([message(1, ADA.id, "@Atlas sum it up"), reply(2, ATLAS, "Friday.", 1)], 2),
    });
    await connected(live);

    fireEvent.click(screen.getByRole("button", { name: /^Go to the request of Ada Lovelace/ }));

    await waitFor(() => expect(scroll).toHaveBeenCalledWith({ block: "center", behavior }));
    expect(scrolledTo).toEqual([
      screen.getByText("@Atlas sum it up", { selector: "[data-testid=message-text]" }).closest("article"),
    ]);
  } finally {
    matchMedia.mockRestore();
    scroll.mockRestore();
  }
});

// fails if: a reply whose request is older than the loaded page shows no quote, or the click does not load the history
// down to the request
it("a quote whose request is not loaded yet is fetched, and clicking it loads the history down to the request", async () => {
  const older = Array.from({ length: 49 }, (_, i) => message(i + 2, BEA_ID, `old ${i + 2}`));
  const recent = Array.from({ length: 49 }, (_, i) => message(i + 51, BEA_ID, `recent ${i + 51}`));
  const { live } = renderRoom({
    [EVENTS]: page([...recent, reply(100, ATLAS, "Friday.", 1)], 100),
    [`${EVENTS}?after=0&limit=1`]: page([message(1, ADA.id, "@Atlas sum it up")], 100),
    [`${EVENTS}?before=51`]: page(
      [message(1, ADA.id, "@Atlas sum it up"), ...older, message(50, BEA_ID, "old 50")],
      100,
    ),
  });
  await connected(live);
  const quote = await screen.findByRole("button", { name: /^Go to the request of Ada Lovelace/ });
  expect(quote).toHaveTextContent("@Atlas sum it up");

  fireEvent.click(quote);

  const request = (await screen.findByText("@Atlas sum it up", { selector: "[data-testid=message-text]" })).closest(
    "article",
  );
  await waitFor(() => expect(scrolledTo).toEqual([request]));
  expect(request).toHaveAttribute("data-highlighted", "true");
});

// fails if: a request that could not be fetched once leaves the reply without its quote for good
it.each([new TypeError("lost"), { status: 503, body: {} }])(
  "a request that failed to load is fetched again, and the quote shows (%j)",
  async (failure) => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
    const recent = Array.from({ length: 49 }, (_, i) => message(i + 51, BEA_ID, `recent ${i + 51}`));
    const { live, api } = renderRoom({
      [EVENTS]: page([...recent, reply(100, ATLAS, "Friday.", 1)], 100),
      [`${EVENTS}?after=0&limit=1`]: [failure, page([message(1, ADA.id, "@Atlas sum it up")], 100)],
    });
    await connected(live);
    await screen.findByText("Friday.");
    await waitFor(() => expect(api.requests).toContain(`GET ${EVENTS}?after=0&limit=1`));

    await act(() => vi.advanceTimersByTimeAsync(5_000));

    const quote = await screen.findByRole("button", { name: /^Go to the request of Ada Lovelace/ });
    expect(quote).toHaveTextContent("@Atlas sum it up");
    expect(api.requests.filter((call) => call === `GET ${EVENTS}?after=0&limit=1`)).toHaveLength(2);
  },
);

// fails if: a request that fails after the Room closed is fetched again, so the closed Room is asked every 5 seconds
it("a request that fails after the Room closed is not fetched again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  let fail!: (reply: Error) => void;
  const held = new Promise<Error>((resolve) => {
    fail = resolve;
  });
  const recent = Array.from({ length: 49 }, (_, i) => message(i + 51, BEA_ID, `recent ${i + 51}`));
  const { live, api, unmount } = renderRoom({
    [EVENTS]: page([...recent, reply(100, ATLAS, "Friday.", 1)], 100),
    [`${EVENTS}?after=0&limit=1`]: [held],
  });
  await connected(live);
  await screen.findByText("Friday.");
  await waitFor(() => expect(api.requests).toContain(`GET ${EVENTS}?after=0&limit=1`));

  unmount();
  await act(async () => fail(new TypeError("lost")));
  await act(() => vi.advanceTimersByTimeAsync(10_000));

  expect(api.requests.filter((call) => call === `GET ${EVENTS}?after=0&limit=1`)).toHaveLength(1);
});
