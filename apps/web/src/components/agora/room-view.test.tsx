import { PostMessageBody } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { wasRead, writes } from "@/testing/requests.ts";
import { roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const BEA_ID = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const ROOM = {
  id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1",
  name: "Product launch",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA_ID, name: "Bea Souza", role: "member" as const },
  ],
};
const EVENTS = `/api/rooms/${ROOM.id}/events`;
const MESSAGES = `POST /api/rooms/${ROOM.id}/messages`;
// #20: the Room also reads, when it opens, the runs whose line it shows until dismissed.
const ATTENTION = `GET /api/rooms/${ROOM.id}/runs/attention`;

const message = (seq: number, authorId: string, text: string, createdAt = "2026-10-02T10:00:00.000Z") => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author: { type: "user", id: authorId },
  payload: { text },
  createdAt,
});
const page = (events: unknown[], lastSeq: number) => ({ status: 200, body: { events, lastSeq } });
const EMPTY = page([], 0);
const invalid = (detail: string) => ({
  status: 400,
  body: { type: "about:blank", title: "Invalid request", status: 400, code: "validation_failed", detail },
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type OpenedRoom = typeof ROOM & { agents?: Array<{ agentId: string; name: string; archived: boolean }> };

function renderRoom(
  routes: Parameters<typeof fakeApiFetch>[0],
  user: typeof ADA = ADA,
  opened: OpenedRoom = ROOM,
  direct?: { name: string },
) {
  const api = fakeApiFetch(routes);
  const live = fakeRealtime();
  const client = createApiClient({ fetch: api.fetch });
  const signedOut: string[] = [];
  // Keyed by the Room, as Work renders it: opening another Room mounts a new RoomView.
  const view = (room: OpenedRoom) => (
    <RoomView
      navigate={() => undefined}
      key={room.id}
      client={client}
      realtime={live.realtime}
      room={roomAs(room, user.id)}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => signedOut.push(room.id)}
      onRemoved={() => undefined}
      direct={direct}
    />
  );
  const { rerender } = render(view(opened));
  /** Opens another Room in the same tab. */
  const open = (room: typeof ROOM) => rerender(view(room));
  return { ...api, live, signedOut, open, sent: () => PostMessageBody.array().parse(api.bodies) };
}

/** The connection the Room opened, once the history is on screen, already told by the server that it is ready. */
async function connected(live: ReturnType<typeof fakeRealtime>) {
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  return source;
}

const pushed = (event: ReturnType<typeof message>) => ({ roomId: ROOM.id, event });

/** A reply the test releases when it wants, to see what the page shows while the request is on its way. */
function held() {
  const { promise, resolve } = Promise.withResolvers<{ status: number; body: unknown } | Error>();
  return { reply: promise, release: resolve };
}

const composer = () => screen.getByRole("textbox", { name: "Message" });
const type = (text: string) => fireEvent.change(composer(), { target: { value: text } });
const pressEnter = (init: { shiftKey?: boolean } = {}) => fireEvent.keyDown(composer(), { key: "Enter", ...init });
const messages = () => screen.queryAllByRole("article");
const textsOnScreen = () => messages().map((article) => within(article).getByTestId("message-text").textContent);

// fails if: the history is ordered by the clock instead of seq, or own and others' messages look the same
it("opening a Room shows its history by seq, own messages on one side and the others' on the other, with name and avatar", async () => {
  renderRoom({
    [EVENTS]: page(
      [
        message(1, BEA_ID, "The brief is ready.", "2026-10-02T10:05:00.000Z"),
        message(2, ADA.id, "Thanks, reading it now.", "2026-10-02T10:01:00.000Z"),
      ],
      2,
    ),
  });

  await screen.findByText("Thanks, reading it now.");
  expect(textsOnScreen()).toEqual(["The brief is ready.", "Thanks, reading it now."]);
  const [theirs, mine] = messages();
  if (!theirs || !mine) throw new Error("expected two messages");
  expect(theirs).toHaveAttribute("data-side", "start");
  expect(mine).toHaveAttribute("data-side", "end");
  expect(within(theirs).getByText("Bea Souza")).toBeVisible();
  expect(within(theirs).getByText("BS")).toBeVisible();
  expect(within(mine).getByText("Ada Lovelace")).toBeInTheDocument();
  expect(within(mine).queryByText("AL")).toBeNull();
});

// fails if: a change of members in the log, written when a person leaves the workspace (#10), shows as a message
it("a change of members in the log does not show as a message", async () => {
  const removed = {
    ...message(2, ADA.id, ""),
    type: "member.removed",
    payload: { userId: BEA_ID, name: "Bea Souza" },
  };
  renderRoom({ [EVENTS]: page([message(1, BEA_ID, "The brief is ready."), removed], 2) });

  await screen.findByText("The brief is ready.");
  expect(messages()).toHaveLength(1);
});

// fails if: Enter does not send, the message waits for the server to appear, a quick send blinks Sending…, or it is
// not confirmed by its seq
it("Enter sends the message, which shows at once, says Sending… only after one second and is confirmed when its seq arrives", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const post = held();
  const api = renderRoom({ [EVENTS]: EMPTY, [MESSAGES]: post.reply });
  await screen.findByRole("textbox", { name: "Message" });

  type("Hello Bea");
  pressEnter();

  expect(textsOnScreen()).toEqual(["Hello Bea"]);
  expect(composer()).toHaveValue("");
  await waitFor(() => expect(api.sent()).toHaveLength(1));
  expect(screen.queryByText("Sending…")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(screen.getByText("Sending…")).toBeVisible();
  const [sent] = api.sent();
  expect(sent?.text).toBe("Hello Bea");
  expect(sent?.eventId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

  post.release({ status: 201, body: { ...message(1, ADA.id, "Hello Bea"), eventId: sent?.eventId } });

  await waitFor(() => expect(screen.queryByText("Sending…")).toBeNull());
  expect(textsOnScreen()).toEqual(["Hello Bea"]);
});

// fails if: Shift+Enter sends instead of breaking the line
it("Shift+Enter does not send", async () => {
  const api = renderRoom({ [EVENTS]: EMPTY });
  await screen.findByRole("textbox", { name: "Message" });

  type("first line");
  pressEnter({ shiftKey: true });

  expect(composer()).toHaveValue("first line");
  expect(writes(api.requests)).toEqual([]);
});

// fails if: a send that fails gives up at once, or the retry uses a new event_id and duplicates the message
it("a send that fails stays sending and goes through by itself, with the same event_id, once the network is back", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const retry = held();
  const api = renderRoom({ [EVENTS]: EMPTY, [MESSAGES]: [new TypeError("Failed to fetch"), retry.reply] });
  await screen.findByRole("textbox", { name: "Message" });

  type("Hello Bea");
  pressEnter();
  await waitFor(() => expect(api.sent()).toHaveLength(1));
  await act(() => vi.advanceTimersByTimeAsync(1_000));

  expect(screen.getByText("Sending…")).toBeVisible();
  expect(screen.queryByText("Not sent")).toBeNull();
  const [first, again] = api.sent();
  expect(again).toEqual(first);
  retry.release({ status: 201, body: { ...message(1, ADA.id, "Hello Bea"), eventId: first?.eventId } });

  await waitFor(() => expect(screen.queryByText("Sending…")).toBeNull());
  expect(textsOnScreen()).toEqual(["Hello Bea"]);
});

// fails if: a message is retried forever without telling the person, or "Try again" duplicates it
it("after 30 seconds of failed attempts the message shows Not sent · Try again, which sends it once with the same event_id", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  // Attempts at 0, 1, 3, 7, 15, 23 and 30 seconds: seven, all failing.
  const offline = Array.from({ length: 7 }, () => new TypeError("Failed to fetch"));
  const retry = held();
  const api = renderRoom({ [EVENTS]: EMPTY, [MESSAGES]: [...offline, retry.reply] });
  await screen.findByRole("textbox", { name: "Message" });

  type("Hello Bea");
  pressEnter();
  await waitFor(() => expect(api.sent()).toHaveLength(1));
  await act(() => vi.advanceTimersByTimeAsync(30_000));

  expect(await screen.findByText("Not sent")).toBeVisible();
  expect(screen.queryByText("Sending…")).toBeNull();
  expect(api.sent()).toHaveLength(7);
  const attempts = api.sent().length;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Sending…")).toBeVisible();
  await waitFor(() => expect(api.sent()).toHaveLength(attempts + 1));
  expect(new Set(api.sent().map((body) => body.eventId)).size).toBe(1);
  const [{ eventId } = { eventId: "" }] = api.sent();
  retry.release({ status: 201, body: { ...message(1, ADA.id, "Hello Bea"), eventId } });

  await waitFor(() => expect(screen.queryByText("Sending…")).toBeNull());
  expect(textsOnScreen()).toEqual(["Hello Bea"]);
});

// fails if: opening another Room drops the messages of this one still waiting to be sent
it("a message not sent yet keeps being sent while another Room is open, and shows again when coming back", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const hiring = { ...ROOM, id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c2", name: "Hiring" };
  const retry = held();
  const api = renderRoom({
    [EVENTS]: EMPTY,
    [`/api/rooms/${hiring.id}/events`]: EMPTY,
    [MESSAGES]: [new TypeError("Failed to fetch"), retry.reply],
  });
  await screen.findByRole("textbox", { name: "Message" });
  type("Hello Bea");
  pressEnter();
  await waitFor(() => expect(api.sent()).toHaveLength(1));

  api.open(hiring);
  await screen.findByRole("textbox", { name: "Message" });
  expect(screen.queryByText("Sending…")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  await waitFor(() => expect(api.sent()).toHaveLength(2));
  api.open(ROOM);

  expect(await screen.findByText("Sending…")).toBeVisible();
  expect(textsOnScreen()).toEqual(["Hello Bea"]);
  const [first, again] = api.sent();
  expect(again).toEqual(first);
  retry.release({ status: 201, body: { ...message(1, ADA.id, "Hello Bea"), eventId: first?.eventId } });
  await waitFor(() => expect(screen.queryByText("Sending…")).toBeNull());
  expect(textsOnScreen()).toEqual(["Hello Bea"]);
});

// fails if: a send the Room refuses with 404, the person no longer in it (#14) or suspended (#310), keeps what they
// wrote in the tab, to show again as "Not sent · Try again" when the Room opens once more (#3, P5)
it("a message the Room answers with 404 while another Room is open is dropped, and does not show again when coming back", async () => {
  const hiring = { ...ROOM, id: "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c2", name: "Hiring" };
  const gone = held();
  const api = renderRoom({
    [EVENTS]: [EMPTY, EMPTY],
    [`/api/rooms/${hiring.id}/events`]: EMPTY,
    [MESSAGES]: gone.reply,
  });
  await screen.findByRole("textbox", { name: "Message" });
  type("Hello Bea");
  pressEnter();
  await waitFor(() => expect(api.sent()).toHaveLength(1));

  api.open(hiring);
  await screen.findByRole("textbox", { name: "Message" });
  gone.release({ status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } });
  await waitFor(() => expect(api.requests.filter((call) => call === MESSAGES)).toHaveLength(1));
  api.open(ROOM);

  await waitFor(() => expect(api.requests.filter((call) => call === `GET ${EVENTS}`)).toHaveLength(2));
  await screen.findByRole("textbox", { name: "Message" });
  expect(screen.queryByText("Hello Bea")).toBeNull();
  expect(screen.queryByText("Not sent")).toBeNull();
  expect(api.sent()).toHaveLength(1);
});

// fails if: the composer is blocked while offline, or messages written offline are stored out of order
it("three messages written without connection are sent in the order they were written when the connection is back", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const down = new TypeError("Failed to fetch");
  const stored = (seq: number, text: string) => (eventId: string | undefined) => ({
    status: 201,
    body: { ...message(seq, ADA.id, text), eventId },
  });
  const replies = [held(), held(), held()];
  const api = renderRoom({ [EVENTS]: EMPTY, [MESSAGES]: [down, ...replies.map((reply) => reply.reply)] });
  const source = await connected(api.live);
  act(() => source.drop());

  for (const text of ["one", "two", "three"]) {
    type(text);
    pressEnter();
  }
  expect(composer()).toHaveValue("");
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(screen.getAllByText("Sending…")).toHaveLength(3);
  const reopened = await connected(api.live);
  expect(reopened).not.toBe(source);
  for (const [n, text] of ["one", "two", "three"].entries()) {
    await waitFor(() => expect(api.sent()).toHaveLength(n + 2));
    replies[n]?.release(stored(n + 1, text)(api.sent()[n + 1]?.eventId));
  }

  await waitFor(() => expect(screen.queryByText("Sending…")).toBeNull());
  expect(api.sent().map((body) => body.text)).toEqual(["one", "one", "two", "three"]);
  expect(textsOnScreen()).toEqual(["one", "two", "three"]);
});

// fails if: a message written without connection, whose request hangs, stays sending after the connection is back
it("a message written without connection whose request never answers is sent again when the connection is back", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const hanging = held();
  const retry = held();
  const api = renderRoom({ [EVENTS]: EMPTY, [MESSAGES]: [hanging.reply, retry.reply] });
  const source = await connected(api.live);
  act(() => source.drop());

  type("Hello Bea");
  pressEnter();
  await waitFor(() => expect(api.sent()).toHaveLength(1));
  await act(() => vi.advanceTimersByTimeAsync(4_000));
  await connected(api.live);
  await act(() => vi.advanceTimersByTimeAsync(1_000));

  await waitFor(() => expect(api.sent()).toHaveLength(2));
  const [first, again] = api.sent();
  expect(again).toEqual(first);
  retry.release({ status: 201, body: { ...message(1, ADA.id, "Hello Bea"), eventId: first?.eventId } });
  await waitFor(() => expect(screen.queryByText("Sending…")).toBeNull());
  expect(textsOnScreen()).toEqual(["Hello Bea"]);
});

// fails if: an empty or blank message is sent, or the refusal does not say what to fix
it.each([
  { name: "empty", text: "", alert: "Write a message before sending it." },
  { name: "only spaces", text: "   \n ", alert: "Write a message before sending it." },
  { name: "over 20,000 characters", text: "x".repeat(20_001), alert: "This message is too long. Shorten it to send." },
])(
  "a message that is $name is refused on the page with a clear message, and the text is kept",
  async ({ text, alert }) => {
    const api = renderRoom({ [EVENTS]: EMPTY });
    await screen.findByRole("textbox", { name: "Message" });

    type(text);
    pressEnter();

    expect(await screen.findByRole("alert")).toHaveTextContent(alert);
    expect(composer()).toHaveValue(text);
    expect(writes(api.requests)).toEqual([]);
    expect(messages()).toHaveLength(0);
  },
);

// fails if: a refusal from the API loses what the person typed
it("a message the API refuses shows the API's message and gives the text back to the composer", async () => {
  renderRoom({ [EVENTS]: EMPTY, [MESSAGES]: invalid("text: Use at most 20,000 characters in a message.") });
  await screen.findByRole("textbox", { name: "Message" });

  type("Hello Bea");
  pressEnter();

  expect(await screen.findByRole("alert")).toHaveTextContent("Use at most 20,000 characters in a message.");
  expect(composer()).toHaveValue("Hello Bea");
  expect(messages()).toHaveLength(0);
});

// fails if: scrolling up does not bring the older messages, or puts them after the newer ones
it("scrolling to the top loads the older messages before the ones on screen", async () => {
  renderRoom({
    [EVENTS]: page([message(3, BEA_ID, "third"), message(4, ADA.id, "fourth")], 4),
    [`${EVENTS}?before=3`]: page([message(1, BEA_ID, "first"), message(2, ADA.id, "second")], 4),
  });
  await screen.findByText("fourth");

  fireEvent.scroll(screen.getByRole("log", { name: "Conversation" }), { target: { scrollTop: 0 } });

  expect(await screen.findByText("first")).toBeVisible();
  expect(textsOnScreen()).toEqual(["first", "second", "third", "fourth"]);
});

// fails if: the start of the history asks the API for older messages that cannot exist
it("at the start of the history, scrolling up asks for nothing", async () => {
  const api = renderRoom({ [EVENTS]: page([message(1, BEA_ID, "first")], 1) });
  await screen.findByText("first");
  const before = api.requests.length;

  fireEvent.scroll(screen.getByRole("log", { name: "Conversation" }), { target: { scrollTop: 0 } });

  expect(wasRead(api.requests.slice(before), EVENTS)).toBe(false);
  expect(writes(api.requests.slice(before))).toEqual([]);
});

// fails if: messages other people sent meanwhile are skipped, so the own message shows out of the Room's order
it("when the seq of a sent message skips ahead, the messages in between are fetched and shown in seq order", async () => {
  const post = held();
  const api = renderRoom({
    [EVENTS]: page([message(1, BEA_ID, "first")], 1),
    [MESSAGES]: post.reply,
    [`${EVENTS}?after=1`]: page([message(2, BEA_ID, "second"), message(3, ADA.id, "mine")], 3),
  });
  await screen.findByText("first");

  type("mine");
  pressEnter();
  await waitFor(() => expect(api.sent()).toHaveLength(1));
  const [sent] = api.sent();
  post.release({ status: 201, body: { ...message(3, ADA.id, "mine"), eventId: sent?.eventId } });

  expect(await screen.findByText("second")).toBeVisible();
  expect(textsOnScreen()).toEqual(["first", "second", "mine"]);
  expect(api.requests).toContain(`GET ${EVENTS}?after=1`);
});

// fails if: the gap before a sent message is filled with one page only, leaving the rest of it missing
it("when more than one page was written in between, every page up to the sent message is fetched", async () => {
  const post = held();
  const between = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, n) => message(from + n, BEA_ID, `from Bea ${from + n}`));
  const api = renderRoom({
    [EVENTS]: page([message(1, BEA_ID, "first")], 1),
    [MESSAGES]: post.reply,
    [`${EVENTS}?after=1`]: page(between(2, 51), 102),
    [`${EVENTS}?after=51`]: page(between(52, 101), 102),
  });
  await screen.findByText("first");

  type("mine");
  pressEnter();
  await waitFor(() => expect(api.sent()).toHaveLength(1));
  const [sent] = api.sent();
  post.release({ status: 201, body: { ...message(102, ADA.id, "mine"), eventId: sent?.eventId } });

  expect(await screen.findByText("from Bea 101")).toBeInTheDocument();
  expect(messages()).toHaveLength(102);
  expect(textsOnScreen().slice(49, 53)).toEqual(["from Bea 50", "from Bea 51", "from Bea 52", "from Bea 53"]);
  expect(textsOnScreen().at(-1)).toBe("mine");
  expect(writes(api.requests)).toEqual([MESSAGES]);
  expect(api.requests).toContain(`GET ${EVENTS}?after=1`);
  expect(api.requests).toContain(`GET ${EVENTS}?after=51`);
});

// fails if: a message whose reply was lost shows twice, or is sent again after the log confirmed it
it("a message whose reply was lost is confirmed by the realtime log, shown once and not sent again", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const api = renderRoom({ [EVENTS]: page([message(1, BEA_ID, "first")], 1), [MESSAGES]: new TypeError("lost") });
  const source = await connected(api.live);

  type("lost reply");
  pressEnter();
  await waitFor(() => expect(api.sent()).toHaveLength(1));
  const [lost] = api.sent();
  act(() =>
    source.emit("room.event", pushed({ ...message(2, ADA.id, "lost reply"), eventId: lost?.eventId ?? "" }), "2"),
  );
  await act(() => vi.advanceTimersByTimeAsync(10_000));

  expect(textsOnScreen()).toEqual(["first", "lost reply"]);
  expect(screen.queryByText("Sending…")).toBeNull();
  expect(api.sent()).toHaveLength(1);
});

// fails if: a message written by someone else needs a reload to appear
it("a message another member writes appears at once, after the history, without reloading", async () => {
  const api = renderRoom({ [EVENTS]: page([message(1, BEA_ID, "first")], 1) });
  const source = await connected(api.live);

  act(() => source.emit("room.event", pushed(message(2, BEA_ID, "live from Bea")), "2"));

  expect(await screen.findByText("live from Bea")).toBeVisible();
  expect(textsOnScreen()).toEqual(["first", "live from Bea"]);
  expect(new URL(source.url, "http://web.test").searchParams.getAll("room")).toEqual([`${ROOM.id}:1`]);
});

// fails if: an event delivered twice shows twice
it("an event delivered twice is shown once", async () => {
  const api = renderRoom({ [EVENTS]: page([message(1, BEA_ID, "first")], 1) });
  const source = await connected(api.live);

  act(() => source.emit("room.event", pushed(message(2, BEA_ID, "only once")), "2"));
  act(() => source.emit("room.event", pushed(message(2, BEA_ID, "only once")), "2"));
  act(() => source.emit("room.event", pushed(message(1, BEA_ID, "first")), "1"));

  await screen.findByText("only once");
  expect(textsOnScreen()).toEqual(["first", "only once"]);
});

// fails if: an event beyond the next seq is shown with a hole before it
it("an event beyond the next seq fetches the missing range first and shows everything in order", async () => {
  const api = renderRoom({
    [EVENTS]: page([message(1, BEA_ID, "first")], 1),
    [`${EVENTS}?after=1`]: page([message(2, BEA_ID, "second"), message(3, BEA_ID, "third")], 3),
  });
  const source = await connected(api.live);

  act(() => source.emit("room.event", pushed(message(3, BEA_ID, "third")), "3"));

  expect(await screen.findByText("second")).toBeVisible();
  expect(textsOnScreen()).toEqual(["first", "second", "third"]);
  expect(api.requests).toContain(`GET ${EVENTS}?after=1`);
});

// fails if: after a drop the connection asks again from the start, or from where it began, instead of the last seq
it("after the connection drops it reconnects by itself from the last seq on screen", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const api = renderRoom({ [EVENTS]: page([message(1, BEA_ID, "first")], 1) });
  const source = await connected(api.live);
  act(() => source.emit("room.event", pushed(message(2, BEA_ID, "second")), "2"));
  await screen.findByText("second");

  act(() => source.drop());
  await act(() => vi.advanceTimersByTimeAsync(1_000));

  const again = api.live.latest();
  expect(again).not.toBe(source);
  expect(new URL(again.url, "http://web.test").searchParams.getAll("room")).toEqual([`${ROOM.id}:2`]);
});

// fails if: a session that ended while the Room was open leaves the person on a broken page
it("a session that ended while opening the Room leads back to the sign-in page", async () => {
  const api = renderRoom({
    [EVENTS]: { status: 401, body: { type: "about:blank", title: "Unauthorized", status: 401, code: "unauthorized" } },
  });

  await waitFor(() => expect(api.signedOut).toEqual([ROOM.id]));
});

const BEA = { id: BEA_ID, name: "Bea Souza", email: "bea@example.com", photoVersion: null };

// fails if: a Room without messages shows a blank conversation, or the composer is not ready to write
it("a Room without messages shows its start, with the composer focused, and the admin sees Add people and Add agent", async () => {
  renderRoom({ [EVENTS]: EMPTY });

  expect(await screen.findByRole("heading", { level: 2, name: "This is the start of Product launch" })).toBeVisible();
  expect(
    screen.getByText("Add people and agents to work together here. Everyone in the Room sees the whole conversation."),
  ).toBeVisible();
  expect(composer()).toHaveFocus();
  expect(composer()).toBeEnabled();
  expect(screen.getByRole("button", { name: "Add people" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Add agent" })).toBeVisible();
});

// fails if: a direct message without messages reads as a Room, with its "#", its text or its Add people and Add agent,
// or does not say that only the two people read it (ADR-0135, #1189)
it("a direct message without messages says only the two people read it, with nothing of a Room's start", async () => {
  renderRoom({ [EVENTS]: EMPTY }, ADA, ROOM, { name: "Bea Souza" });

  expect(
    await screen.findByRole("heading", { level: 2, name: "This is the start of your direct message with Bea Souza" }),
  ).toBeVisible();
  expect(screen.getByText("Only you and Bea Souza can read these messages.")).toBeVisible();
  // The "#" of a Room's start is its hidden Hash icon, drawn only with this title and text: gone with them.
  expect(screen.queryByText(/This is the start of Product launch/)).not.toBeInTheDocument();
  expect(screen.queryByText(/Everyone in the Room/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Add people" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Add agent" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /in this Room/ })).not.toBeInTheDocument();
  expect(composer()).toBeEnabled();
});

// fails if: the start of the Room leaves out who is in it, counts an archived agent, drops Add people or Add agent,
// or the group does not open the Members panel
it("the start of the Room shows the group of its people and agents, beside Add people and Add agent", async () => {
  const agent = (n: number, name: string, archived = false) => ({
    agentId: `agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d${n}`,
    name,
    archived,
  });
  renderRoom({ [EVENTS]: EMPTY }, ADA, { ...ROOM, agents: [agent(1, "Atlas"), agent(2, "Old helper", true)] });

  await screen.findByRole("heading", { level: 2, name: "This is the start of Product launch" });
  const group = screen.getByRole("button", { name: "2 people and 1 agent in this Room" });
  expect(screen.getByRole("button", { name: "Add people" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Add agent" })).toBeVisible();
  expect(screen.queryByRole("complementary", { name: "Room details" })).toBeNull();

  fireEvent.click(group);
  expect(screen.getByRole("complementary", { name: "Room details" })).toBeVisible();
});

// fails if: a member who is not an admin is offered to add people or agents
it("a member who is not an admin sees the start of the Room without Add people or Add agent", async () => {
  renderRoom({ [EVENTS]: EMPTY }, BEA);

  expect(await screen.findByRole("heading", { level: 2, name: "This is the start of Product launch" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Add people" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add agent" })).toBeNull();
});

// fails if: the start of the Room stays on screen once there are messages
it("a Room with messages does not show its start", async () => {
  renderRoom({ [EVENTS]: page([message(1, BEA_ID, "The brief is ready.")], 1) });

  await screen.findByText("The brief is ready.");
  expect(screen.queryByText("This is the start of Product launch")).toBeNull();
});

const added = (seq: number, target: { id: string; name: string }) => ({
  ...message(seq, ADA.id, ""),
  type: "member.added",
  payload: { userId: target.id, name: target.name },
});
const JUST_ADA = { ...ROOM, members: [{ userId: ADA.id, name: ADA.name, role: "admin" as const }] };
const START = { level: 2, name: "This is the start of Product launch" } as const;

// fails if: a line of the log that is not a message takes away the start of the Room (#221), or the group at the start
// leaves out who was added
it("a Room whose log has only system lines keeps its start, with the lines below it and the group showing who was added", async () => {
  renderRoom({ [EVENTS]: page([added(1, { id: BEA_ID, name: "Bea Souza" })], 1) }, ADA, JUST_ADA);

  const line = await screen.findByRole("note");
  expect(line).toHaveTextContent("Ada Lovelace added Bea Souza");
  const start = screen.queryByRole("heading", START);
  expect(start).toBeVisible();
  if (!start) throw new Error("expected the start of the Room");
  expect(start.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByRole("button", { name: "2 people in this Room" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Add people" })).toBeVisible();
});

// fails if: the first message, arriving live after a system line, leaves the start of the Room on screen (#221)
it("the first message takes away the start of the Room, and the system lines stay", async () => {
  const { live } = renderRoom({ [EVENTS]: page([added(1, { id: BEA_ID, name: "Bea Souza" })], 1) }, ADA, JUST_ADA);
  await screen.findByRole("note");
  expect(screen.queryByRole("heading", START)).toBeVisible();
  const source = await connected(live);

  act(() => source.emit("room.event", pushed(message(2, BEA_ID, "Hi Ada")), "2"));

  expect(await screen.findByText("Hi Ada")).toBeVisible();
  expect(screen.queryByRole("heading", START)).toBeNull();
  expect(screen.getByRole("note")).toHaveTextContent("Ada Lovelace added Bea Souza");
});

// fails if: a message on its way takes the Room's start away only once the server stores it (#221)
it("a message this person sends takes away the start of the Room at once", async () => {
  const post = held();
  renderRoom(
    { [EVENTS]: page([added(1, { id: BEA_ID, name: "Bea Souza" })], 1), [MESSAGES]: post.reply },
    ADA,
    JUST_ADA,
  );
  await screen.findByRole("note");
  expect(screen.queryByRole("heading", START)).toBeVisible();

  type("Hello Bea");
  pressEnter();

  expect(screen.getByText("Hello Bea")).toBeVisible();
  expect(screen.queryByRole("heading", START)).toBeNull();
});

// fails if: a Room whose latest page has only system lines shows its start while older pages, with messages, are
// still to load
it("a Room whose latest page has only system lines, with older pages still to load, does not show its start", async () => {
  renderRoom({ [EVENTS]: page([added(51, { id: BEA_ID, name: "Bea Souza" })], 51) }, ADA, JUST_ADA);

  await screen.findByRole("note");
  expect(screen.queryByRole("heading", START)).toBeNull();
});

// fails if: a quick load blinks the skeleton, a slow one shows nothing, or the composer waits for the history
it("opening a Room shows the message skeleton only after one second, with the composer ready to write", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const history = held();
  renderRoom({ [EVENTS]: history.reply });
  await screen.findByRole("textbox", { name: "Message" });

  expect(screen.queryByRole("status", { name: "Loading messages" })).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(screen.getByRole("status", { name: "Loading messages" })).toBeInTheDocument();
  type("Hello Bea");
  expect(composer()).toHaveValue("Hello Bea");

  history.release(page([message(1, BEA_ID, "first")], 1));
  expect(await screen.findByText("first")).toBeVisible();
  expect(screen.queryByRole("status", { name: "Loading messages" })).toBeNull();
});

// fails if: loading older messages shows nothing, or the line stays after they arrive
it("while older messages load, a line at the top says Loading earlier messages…", async () => {
  const older = held();
  renderRoom({
    [EVENTS]: page([message(3, BEA_ID, "third")], 3),
    [`${EVENTS}?before=3`]: older.reply,
  });
  await screen.findByText("third");

  fireEvent.scroll(screen.getByRole("log", { name: "Conversation" }), { target: { scrollTop: 0 } });

  expect(await screen.findByText("Loading earlier messages…")).toHaveRole("status");
  older.release(page([message(1, BEA_ID, "first"), message(2, ADA.id, "second")], 3));
  expect(await screen.findByText("first")).toBeVisible();
  expect(screen.queryByText("Loading earlier messages…")).toBeNull();
  expect(textsOnScreen()).toEqual(["first", "second", "third"]);
});

/** #469: the observer of the conversation's heights, which jsdom lacks; `resized` tells it a height changed. */
class FakeResizeObserver implements ResizeObserver {
  static all: FakeResizeObserver[] = [];
  readonly callback: ResizeObserverCallback;
  readonly observed = new Set<Element>();
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    FakeResizeObserver.all.push(this);
  }
  observe(target: Element) {
    this.observed.add(target);
  }
  unobserve(target: Element) {
    this.observed.delete(target);
  }
  disconnect() {
    FakeResizeObserver.all = FakeResizeObserver.all.filter((each) => each !== this);
  }
  static resized() {
    for (const each of FakeResizeObserver.all) each.callback([], each);
  }
}

/** #469: the conversation's box, which jsdom does not lay out; changing `box` changes what the element reports. */
function layOut(box: { scrollHeight: number; clientHeight: number; scrollTop: number }) {
  const conversation = screen.getByRole("log", { name: "Conversation" });
  Object.defineProperty(conversation, "scrollHeight", { configurable: true, get: () => box.scrollHeight });
  Object.defineProperty(conversation, "clientHeight", { configurable: true, get: () => box.clientHeight });
  Object.defineProperty(conversation, "scrollTop", {
    configurable: true,
    get: () => box.scrollTop,
    set: (value: number) => {
      box.scrollTop = value;
    },
  });
  fireEvent.scroll(conversation);
  return conversation;
}

// fails if: a height that changes without a render of the conversation ("Sending…" after a second, a font, a citation
// resolving) leaves the end of the conversation under the composer while the person was at the end (#469)
it("at the end, a change of height keeps the conversation at the end", async () => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  renderRoom({ [EVENTS]: page([message(3, BEA_ID, "third")], 3) });
  await screen.findByText("third");
  const box = { scrollHeight: 1000, clientHeight: 400, scrollTop: 600 };
  layOut(box);

  box.scrollHeight = 1022;
  act(() => FakeResizeObserver.resized());

  expect(box.scrollTop).toBe(1022);
});

// fails if: a change of height takes to the end someone reading above it (#469)
it("reading above, a change of height leaves the conversation where it is", async () => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  renderRoom({ [EVENTS]: page([message(3, BEA_ID, "third")], 3) });
  await screen.findByText("third");
  const box = { scrollHeight: 1000, clientHeight: 400, scrollTop: 300 };
  layOut(box);

  box.scrollHeight = 1300;
  act(() => FakeResizeObserver.resized());

  expect(box.scrollTop).toBe(300);
});

// fails if: the older page is asked only at the top wall, so the person always waits its whole latency (#469), or it
// is asked while more than a screen is still above
it("the older page is asked about a screen before the top, and the message read stays where it was", async () => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  const older = held();
  const api = renderRoom({
    [EVENTS]: page([message(3, BEA_ID, "third")], 3),
    [`${EVENTS}?before=3`]: older.reply,
  });
  await screen.findByText("third");
  const box = { scrollHeight: 3000, clientHeight: 400, scrollTop: 900 };
  const conversation = layOut(box);
  expect(wasRead(api.requests, `${EVENTS}?before=3`)).toBe(false);

  box.scrollTop = 390;
  fireEvent.scroll(conversation);
  expect(await screen.findByText("Loading earlier messages…")).toBeVisible();
  box.scrollHeight = 4000;
  older.release(page([message(1, BEA_ID, "first"), message(2, ADA.id, "second")], 3));
  await screen.findByText("first");
  act(() => FakeResizeObserver.resized());

  // 2,610 px from the end before, and after.
  expect(box.scrollTop).toBe(1390);
});

// fails if: anchoring the article or retaining an outdated scroll position moves the text being read after pagination.
it.each([
  { removeHeader: false, scrollWhileLoading: false, scrollTop: 1390, textTop: 46 },
  { removeHeader: true, scrollWhileLoading: false, scrollTop: 1366, textTop: 46 },
  { removeHeader: false, scrollWhileLoading: true, scrollTop: 1410, textTop: 26 },
  { removeHeader: true, scrollWhileLoading: true, scrollTop: 1386, textTop: 26 },
])(
  "paging preserves the read text with a live arrival (remove header: $removeHeader, scroll: $scrollWhileLoading)",
  async (next) => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const older = held();
    const api = renderRoom({
      [EVENTS]: page([message(3, BEA_ID, "third")], 3),
      [`${EVENTS}?before=3`]: older.reply,
    });
    const text = await screen.findByText("third");
    const source = await connected(api.live);
    const article = text.closest("article");
    if (!article) throw new Error("The message has no anchor");
    const box = { scrollHeight: 3000, clientHeight: 400, scrollTop: 900 };
    const conversation = layOut(box);
    let messageTop = 400;
    let messageHeight = 65;
    let textTop = 436;
    vi.spyOn(article, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, messageTop - box.scrollTop, 760, messageHeight),
    );
    vi.spyOn(text, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, textTop - box.scrollTop, 74, 21));

    box.scrollTop = 390;
    fireEvent.scroll(conversation);
    expect(await screen.findByText("Loading earlier messages…")).toBeVisible();
    if (next.scrollWhileLoading) {
      box.scrollTop = 410;
      fireEvent.scroll(conversation);
      act(() => FakeResizeObserver.resized());
    }
    // A live message arrives before the browser reports its new height, while the older page is still in transit.
    box.scrollHeight = 3041;
    // A body reflow during the request must not replace the position captured before it.
    textTop += 8;
    act(() => source.emit("room.event", pushed(message(4, ADA.id, "live")), "4"));
    await screen.findByText("live");
    // The preceding page adds 1,000 px; grouping can remove 24 px from the message being read.
    messageTop = 1400;
    messageHeight = next.removeHeader ? 41 : 65;
    textTop = next.removeHeader ? 1412 : 1436;
    box.scrollHeight = next.removeHeader ? 4017 : 4041;
    older.release(page([message(1, BEA_ID, "first"), message(2, next.removeHeader ? BEA_ID : ADA.id, "second")], 4));
    await screen.findByText("first");

    expect(box.scrollTop).toBe(next.scrollTop);
    expect(text.getBoundingClientRect().top).toBe(next.textTop);
    expect(textsOnScreen()).toEqual(["first", "second", "third", "live"]);
  },
);

// fails if: a skipped or unread message becomes the anchor, or inspecting an off-screen body forces its layout.
it.each([
  { name: "a zero-height placeholder", articleTop: 200, articleHeight: 0, bodyTop: 210, bodyRead: false },
  { name: "an article above the viewport", articleTop: 34, articleHeight: 65, bodyTop: 70, bodyRead: false },
  { name: "an article touching the viewport's top", articleTop: 35, articleHeight: 65, bodyTop: 71, bodyRead: false },
  { name: "an article below the viewport", articleTop: 501, articleHeight: 65, bodyTop: 537, bodyRead: false },
  {
    name: "an article touching the viewport's bottom",
    articleTop: 500,
    articleHeight: 65,
    bodyTop: 536,
    bodyRead: false,
  },
  { name: "a body above the viewport", articleTop: 50, articleHeight: 150, bodyTop: 78, bodyRead: true },
  { name: "a body touching the viewport's top", articleTop: 50, articleHeight: 150, bodyTop: 79, bodyRead: true },
  { name: "a body below the viewport", articleTop: 490, articleHeight: 65, bodyTop: 501, bodyRead: true },
  { name: "a body touching the viewport's bottom", articleTop: 490, articleHeight: 65, bodyTop: 500, bodyRead: true },
  { name: "a message of files only", articleTop: 120, articleHeight: 65, bodyTop: null, bodyRead: false },
])("paging preserves the visible text after $name", async (candidate) => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  const older = held();
  const first = message(3, BEA_ID, candidate.bodyTop === null ? "" : "unread");
  const api = renderRoom({
    [EVENTS]: page(
      [
        {
          ...first,
          payload: {
            ...first.payload,
            attachments: [
              { id: "file_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1", name: "Plan.md", kind: "md", sizeBytes: 6 },
            ],
          },
        },
        message(4, ADA.id, "reading"),
      ],
      4,
    ),
    [`${EVENTS}?before=3`]: older.reply,
  });
  const text = await screen.findByText("reading");
  const source = await connected(api.live);
  const box = { scrollHeight: 3000, clientHeight: 400, scrollTop: 900 };
  const conversation = layOut(box);
  vi.spyOn(conversation, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 760, 400));
  const unread = conversation.querySelector<HTMLElement>('article[data-seq="3"]');
  const reading = text.closest("article");
  if (!unread || !reading) throw new Error("The messages have no anchors");
  let inserted = 0;
  const offset = () => inserted - (box.scrollTop - 390);
  vi.spyOn(unread, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, candidate.articleTop + offset(), 760, candidate.articleHeight),
  );
  const body = unread.querySelector<HTMLElement>('[data-testid="message-text"]');
  const bodyBounds =
    body &&
    vi.spyOn(body, "getBoundingClientRect").mockImplementation(
      // The unread message can settle differently; its body is not the visible reading position.
      () => new DOMRect(0, (candidate.bodyTop ?? 0) + offset() + (inserted > 0 ? 24 : 0), 74, 21),
    );
  vi.spyOn(reading, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 120 + offset(), 760, 65));
  vi.spyOn(text, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 156 + offset(), 74, 21));

  box.scrollTop = 390;
  fireEvent.scroll(conversation);
  expect(await screen.findByText("Loading earlier messages…")).toBeVisible();
  if (bodyBounds) expect(bodyBounds).toHaveBeenCalledTimes(candidate.bodyRead ? 1 : 0);
  box.scrollHeight = 3041;
  act(() => source.emit("room.event", pushed(message(5, BEA_ID, "live")), "5"));
  await screen.findByText("live");
  inserted = 1000;
  box.scrollHeight = 4041;
  older.release(page([message(1, BEA_ID, "first"), message(2, BEA_ID, "second")], 5));
  await screen.findByText("first");

  expect(box.scrollTop).toBe(1390);
  expect(text.getBoundingClientRect().top).toBe(156);
});

// fails if: lines that take their height while the older page loads (guessed until they show, #468) leave the message
// read off by what they changed
it("lines that take their height while the older page loads keep the message read where it was", async () => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  const older = held();
  renderRoom({
    [EVENTS]: page([message(3, BEA_ID, "third")], 3),
    [`${EVENTS}?before=3`]: older.reply,
  });
  await screen.findByText("third");
  const box = { scrollHeight: 3000, clientHeight: 400, scrollTop: 900 };
  const conversation = layOut(box);
  box.scrollTop = 390;
  fireEvent.scroll(conversation);
  expect(await screen.findByText("Loading earlier messages…")).toBeVisible();

  box.scrollHeight = 2900;
  act(() => FakeResizeObserver.resized());
  box.scrollHeight = 3900;
  older.release(page([message(1, BEA_ID, "first"), message(2, ADA.id, "second")], 3));
  await screen.findByText("first");

  // 2,510 px from the end once the lines took their height, and after.
  expect(box.scrollTop).toBe(1390);
});

// fails if: the spacer or a day separator takes the guessed height of a line (#468), which moves the message read once
// they show after a jump to the top
it("only messages take a guessed height: the spacer above them and their day do not", async () => {
  renderRoom({ [EVENTS]: page([message(3, BEA_ID, "third")], 3) });
  await screen.findByText("third");
  const conversation = screen.getByRole("log", { name: "Conversation" });
  const notLines = [...conversation.querySelectorAll(":scope > [data-not-a-line]")];

  expect(notLines).toHaveLength(2);
  expect(notLines[0]).toHaveAttribute("aria-hidden", "true");
  expect(notLines[0]).toBeEmptyDOMElement();
  expect(notLines[1]).toContainElement(within(conversation).getByRole("separator"));
  expect(screen.getByRole("article").closest("[data-not-a-line]")).toBeNull();
});

// fails if: an empty Room gets a spacer beside its start, which would share the room the start fills
it("an empty Room has nothing beside its start that is not a line", async () => {
  renderRoom({ [EVENTS]: EMPTY });
  await screen.findByRole("heading", { level: 2, name: "This is the start of Product launch" });

  const conversation = screen.getByRole("log", { name: "Conversation" });
  expect(conversation.querySelectorAll(":scope > [data-not-a-line]")).toHaveLength(0);
});

// fails if: someone 48 px from the end, already reading above it, is taken to the end by a change of height (#469)
it("48 px from the end, a change of height leaves the conversation where it is", async () => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  renderRoom({ [EVENTS]: page([message(3, BEA_ID, "third")], 3) });
  await screen.findByText("third");
  const box = { scrollHeight: 1000, clientHeight: 400, scrollTop: 552 };
  layOut(box);

  box.scrollHeight = 1022;
  act(() => FakeResizeObserver.resized());

  expect(box.scrollTop).toBe(552);
});

// fails if: a render that changes nothing the conversation holds reads its height, which lays out the whole
// conversation, 500 messages long (#468)
it("at the end, opening Room settings reads no height of the conversation", async () => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  renderRoom({ [EVENTS]: page([message(3, BEA_ID, "third")], 3) });
  await screen.findByText("third");
  let reads = 0;
  layOut({
    get scrollHeight() {
      reads += 1;
      return 1000;
    },
    clientHeight: 400,
    scrollTop: 600,
  });
  reads = 0;

  fireEvent.click(screen.getByRole("button", { description: "Open Room details" }));

  expect(screen.getByRole("complementary", { name: "Room details" })).toBeVisible();
  expect(reads).toBe(0);
});

const memberAdded = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "member.added",
  author: { type: "user", id: ADA.id },
  payload: { userId: BEA_ID, name: "Bea Souza" },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const newMessages = () => screen.queryByRole("button", { name: /new messages?$/ });

// fails if: messages that arrive while the person reads above come without a sign, count the person's own message or a
// line of the log, take the focus, or the notice does not lead to the end and go (#473)
it("reading above, messages of others show N new messages, which is announced, and leads to the end", async () => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  const api = renderRoom({ [EVENTS]: page([message(1, BEA_ID, "first")], 1) });
  await screen.findByText("first");
  const source = await connected(api.live);
  const box = { scrollHeight: 1000, clientHeight: 400, scrollTop: 100 };
  layOut(box);
  const focused = document.activeElement;

  act(() => source.emit("room.event", pushed(message(2, BEA_ID, "second")), "2"));
  act(() => source.emit("room.event", pushed(message(3, ADA.id, "mine, from another tab")), "3"));
  act(() => source.emit("room.event", { roomId: ROOM.id, event: memberAdded(4) }, "4"));
  act(() => source.emit("room.event", pushed(message(5, BEA_ID, "third")), "5"));

  const notice = await screen.findByRole("button", { name: "2 new messages" });
  expect(screen.getByRole("status", { name: "New messages" })).toContainElement(notice);
  expect(document.activeElement).toBe(focused);
  box.scrollHeight = 1300;
  fireEvent.click(notice);
  expect(box.scrollTop).toBe(1300);
  expect(newMessages()).toBeNull();
});

// fails if: reaching the end by scrolling leaves the notice, or one shows while the person is at the end (#473)
it("scrolling to the end takes N new messages away, and at the end none shows", async () => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  const api = renderRoom({ [EVENTS]: page([message(1, BEA_ID, "first")], 1) });
  await screen.findByText("first");
  const source = await connected(api.live);
  const box = { scrollHeight: 1000, clientHeight: 400, scrollTop: 100 };
  const conversation = layOut(box);

  act(() => source.emit("room.event", pushed(message(2, BEA_ID, "second")), "2"));
  expect(await screen.findByRole("button", { name: "1 new message" })).toBeVisible();
  box.scrollTop = 600;
  fireEvent.scroll(conversation);
  expect(newMessages()).toBeNull();
  act(() => source.emit("room.event", pushed(message(3, BEA_ID, "third")), "3"));

  expect(await screen.findByText("third")).toBeVisible();
  expect(newMessages()).toBeNull();
});

// fails if: older messages that fail to load leave no trace, or Try again does not fetch them again
it("older messages that fail to load show Couldn’t load earlier messages. with Try again, which loads them", async () => {
  const api = renderRoom({
    [`/api/rooms/${ROOM.id}/reactions?seqs=3`]: { status: 200, body: { lastSeq: 3, reactions: [] } },
    [`/api/rooms/${ROOM.id}/reactions?seqs=1,2`]: { status: 200, body: { lastSeq: 3, reactions: [] } },
    [EVENTS]: page([message(3, BEA_ID, "third")], 3),
    [`${EVENTS}?before=3`]: [
      new TypeError("Failed to fetch"),
      page([message(1, BEA_ID, "first"), message(2, ADA.id, "second")], 3),
    ],
  });
  await screen.findByText("third");
  const conversation = screen.getByRole("log", { name: "Conversation" });

  fireEvent.scroll(conversation, { target: { scrollTop: 0 } });

  expect(await screen.findByText("Couldn’t load earlier messages.")).toBeVisible();
  fireEvent.scroll(conversation, { target: { scrollTop: 0 } });
  expect(api.requests.filter((call) => call === `GET ${EVENTS}?before=3`)).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("first")).toBeVisible();
  expect(screen.queryByText("Couldn’t load earlier messages.")).toBeNull();
  expect(textsOnScreen()).toEqual(["first", "second", "third"]);
});

// fails if: the counter shows too early, too late, or the near limit note reads as an error
it.each([
  { length: 18_999, note: null, counter: null },
  { length: 19_000, note: "Messages can have up to 20,000 characters.", counter: "19,000 / 20,000" },
  { length: 20_000, note: "Messages can have up to 20,000 characters.", counter: "20,000 / 20,000" },
])("a message of $length characters shows the limit note $counter", async ({ length, note, counter }) => {
  renderRoom({ [EVENTS]: EMPTY });
  await screen.findByRole("textbox", { name: "Message" });

  type("x".repeat(length));

  if (note === null) expect(screen.queryByText(/\/ 20,000$/)).toBeNull();
  else {
    expect(screen.getByText(note)).toBeVisible();
    expect(screen.getByText(counter ?? "")).toBeVisible();
  }
  expect(screen.queryByRole("alert")).toBeNull();
  expect(composer()).toHaveAttribute("aria-invalid", "false");
});

// fails if: a message over the limit is only flagged after pressing Enter, or the counter is missing
it("a message over 20,000 characters is flagged while typing, with the counter, and is described to screen readers", async () => {
  renderRoom({ [EVENTS]: EMPTY });
  await screen.findByRole("textbox", { name: "Message" });

  type("x".repeat(21_204));

  expect(screen.getByRole("alert")).toHaveTextContent("This message is too long. Shorten it to send.");
  expect(screen.getByText("21,204 / 20,000")).toBeVisible();
  expect(composer()).toHaveAttribute("aria-invalid", "true");
  expect(composer()).toHaveAccessibleDescription(/This message is too long\. Shorten it to send\./);
});

// fails if: the empty message warning stays on screen after the person starts writing
it("the empty message warning goes away as soon as the person types", async () => {
  renderRoom({ [EVENTS]: EMPTY });
  await screen.findByRole("textbox", { name: "Message" });

  pressEnter();
  expect(await screen.findByRole("alert")).toHaveTextContent("Write a message before sending it.");
  type("H");

  expect(screen.queryByRole("alert")).toBeNull();
  expect(composer()).toHaveAttribute("aria-invalid", "false");
});

// fails if: a failed history cannot be retried locally or recovery never follows live messages
it("a failed Room history retries only its reading and then receives live messages", async () => {
  const api = renderRoom({
    [EVENTS]: [{ status: 500, body: {} }, page([message(1, BEA_ID, "Recovered history")], 1)],
    [ATTENTION]: { status: 200, body: { runs: [] } },
  });
  await screen.findByRole("alert");
  expect(api.live.opened).toHaveLength(0);
  const retry = screen.getByRole("button", { name: "Try again" });
  act(() => {
    retry.click();
    retry.click();
  });
  await screen.findByText("Recovered history");
  const source = await connected(api.live);
  act(() => source.emit("room.event", pushed(message(2, BEA_ID, "Live after recovery"))));
  await screen.findByText("Live after recovery");
  expect(api.requests.filter((request) => request === `GET ${EVENTS}`)).toHaveLength(2);
  expect(api.requests.filter((request) => request === ATTENTION)).toHaveLength(1);
  expect(writes(api.requests)).toEqual([]);
});

// fails if: coming back online leaves a failed history stuck or starts duplicate reads
it("a failed Room history recovers when the browser comes back online", async () => {
  const next = held();
  const api = renderRoom({
    [EVENTS]: [{ status: 503, body: {} }, next.reply],
    [ATTENTION]: { status: 200, body: { runs: [] } },
  });
  await screen.findByRole("alert");
  act(() => window.dispatchEvent(new Event("online")));
  act(() => window.dispatchEvent(new Event("online")));
  await waitFor(() => expect(api.requests.filter((request) => request === `GET ${EVENTS}`)).toHaveLength(2));
  next.release(page([message(1, BEA_ID, "Online again")], 1));
  await screen.findByText("Online again");
  await connected(api.live);
  act(() => window.dispatchEvent(new Event("online")));
  expect(api.requests.filter((request) => request === `GET ${EVENTS}`)).toHaveLength(2);
});

// fails if: a stream that reconnects for another followed Room does not recover this failed history
it("a failed Room history recovers when the shared stream becomes ready", async () => {
  const api = renderRoom({
    [EVENTS]: [{ status: 503, body: {} }, page([message(1, BEA_ID, "Shared connection recovered")], 1)],
    [ATTENTION]: { status: 200, body: { runs: [] } },
  });
  await screen.findByRole("alert");
  const stop = api.live.realtime.follow("room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c2", {
    position: () => 0,
    event: () => undefined,
    ended: () => undefined,
  });
  try {
    await connected(api.live);
    await screen.findByText("Shared connection recovered");
  } finally {
    stop();
  }
});

// fails if: the new unavailable failure stops retries of a message or changes its id on retry
it("a message answered 503 stays pending and retries with the same id", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const next = held();
  const api = renderRoom({ [EVENTS]: EMPTY, [MESSAGES]: [{ status: 503, body: {} }, next.reply] });
  await screen.findByRole("textbox", { name: "Message" });
  type("Keep this message");
  pressEnter();
  await waitFor(() => expect(api.sent()).toHaveLength(1));
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  await waitFor(() => expect(api.sent()).toHaveLength(2));
  expect(screen.getByText("Keep this message")).toBeVisible();
  expect(api.sent()[1]?.eventId).toBe(api.sent()[0]?.eventId);
  next.release({ status: 201, body: { ...message(1, ADA.id, "Keep this message"), eventId: api.sent()[0]?.eventId } });
  await waitFor(() => expect(screen.queryByText("Sending…")).toBeNull());
});
