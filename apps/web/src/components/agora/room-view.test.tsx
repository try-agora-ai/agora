import { PostMessageBody } from "@agora/contracts";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { RoomView } from "./room-view.tsx";

const ADA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace", email: "ada@example.com" };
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

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0], user: typeof ADA = ADA) {
  const api = fakeApiFetch(routes);
  const signedOut: string[] = [];
  render(
    <RoomView
      client={createApiClient({ fetch: api.fetch })}
      room={ROOM}
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => signedOut.push(ROOM.id)}
    />,
  );
  return { ...api, signedOut, sent: () => PostMessageBody.array().parse(api.bodies) };
}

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
  expect(within(mine).getByText("AL")).toBeVisible();
});

// fails if: Enter does not send, the message waits for the server to appear, or it is not confirmed by its seq
it("Enter sends the message, which shows at once as sending and is confirmed when its seq arrives", async () => {
  const post = held();
  const api = renderRoom({ [EVENTS]: EMPTY, [MESSAGES]: post.reply });
  await screen.findByRole("textbox", { name: "Message" });

  type("Hello Bea");
  pressEnter();

  expect(await screen.findByText("Sending…")).toBeVisible();
  expect(textsOnScreen()).toEqual(["Hello Bea"]);
  expect(composer()).toHaveValue("");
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
  expect(api.requests).toEqual([`GET ${EVENTS}`]);
});

// fails if: a failed send is lost, or the retry uses a new event_id and duplicates the message
it("a failed send is marked as not sent, and trying again reuses the same event_id and confirms one message", async () => {
  const retry = held();
  const api = renderRoom({ [EVENTS]: EMPTY, [MESSAGES]: [new TypeError("Failed to fetch"), retry.reply] });
  await screen.findByRole("textbox", { name: "Message" });

  type("Hello Bea");
  pressEnter();

  expect(await screen.findByText("Not sent.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));

  expect(await screen.findByText("Sending…")).toBeVisible();
  expect(screen.queryByText("Not sent.")).toBeNull();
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
  { name: "over 20,000 characters", text: "x".repeat(20_001), alert: "Use at most 20,000 characters in a message." },
])(
  "a message that is $name is refused on the page with a clear message, and the text is kept",
  async ({ text, alert }) => {
    const api = renderRoom({ [EVENTS]: EMPTY });
    await screen.findByRole("textbox", { name: "Message" });

    type(text);
    pressEnter();

    expect(await screen.findByRole("alert")).toHaveTextContent(alert);
    expect(composer()).toHaveValue(text);
    expect(api.requests).toEqual([`GET ${EVENTS}`]);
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

  fireEvent.scroll(screen.getByRole("log", { name: "Conversation" }), { target: { scrollTop: 0 } });

  expect(api.requests).toEqual([`GET ${EVENTS}`]);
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
  await screen.findByText("Sending…");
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
  await screen.findByText("Sending…");
  const [sent] = api.sent();
  post.release({ status: 201, body: { ...message(102, ADA.id, "mine"), eventId: sent?.eventId } });

  expect(await screen.findByText("from Bea 101")).toBeInTheDocument();
  expect(messages()).toHaveLength(102);
  expect(textsOnScreen().slice(49, 53)).toEqual(["from Bea 50", "from Bea 51", "from Bea 52", "from Bea 53"]);
  expect(textsOnScreen().at(-1)).toBe("mine");
  expect(api.requests).toEqual([`GET ${EVENTS}`, MESSAGES, `GET ${EVENTS}?after=1`, `GET ${EVENTS}?after=51`]);
});

// fails if: a message whose reply was lost shows twice, confirmed by the history and still "Not sent."
it("a failed message that the history brings confirmed is shown once, without the failure", async () => {
  const secondPost = held();
  const gap = held();
  const api = renderRoom({
    [EVENTS]: page([message(1, BEA_ID, "first")], 1),
    [MESSAGES]: [new TypeError("Failed to fetch"), secondPost.reply],
    [`${EVENTS}?after=1`]: gap.reply,
  });
  await screen.findByText("first");

  type("lost reply");
  pressEnter();
  expect(await screen.findByText("Not sent.")).toBeVisible();
  type("second");
  pressEnter();
  await screen.findByText("Sending…");
  const [lost, second] = api.sent();
  secondPost.release({ status: 201, body: { ...message(3, ADA.id, "second"), eventId: second?.eventId } });
  gap.release(
    page(
      [
        { ...message(2, ADA.id, "lost reply"), eventId: lost?.eventId },
        { ...message(3, ADA.id, "second"), eventId: second?.eventId },
      ],
      3,
    ),
  );

  await waitFor(() => expect(textsOnScreen()).toEqual(["first", "lost reply", "second"]));
  expect(screen.queryByText("Not sent.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

// fails if: a session that ended while the Room was open leaves the person on a broken page
it("a session that ended while opening the Room leads back to the sign-in page", async () => {
  const api = renderRoom({
    [EVENTS]: { status: 401, body: { type: "about:blank", title: "Unauthorized", status: 401, code: "unauthorized" } },
  });

  await waitFor(() => expect(api.signedOut).toEqual([ROOM.id]));
});

const BEA = { id: BEA_ID, name: "Bea Souza", email: "bea@example.com" };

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
