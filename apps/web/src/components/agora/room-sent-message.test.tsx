import { PostMessageBody } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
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

const message = (seq: number, authorId: string, text: string) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author: { type: "user", id: authorId },
  payload: { text },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const page = (events: unknown[], lastSeq: number) => ({ status: 200, body: { events, lastSeq } });
const unavailable = {
  status: 500,
  body: { type: "about:blank", title: "Internal error", status: 500, code: "internal" },
};

afterEach(() => {
  vi.useRealTimers();
});

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch(routes);
  const live = fakeRealtime();
  const client = createApiClient({ fetch: api.fetch });
  const open = () =>
    render(
      <RoomView
        navigate={() => undefined}
        client={client}
        realtime={live.realtime}
        room={ROOM}
        workspaceName="Acme"
        user={ADA}
        failureText={() => "Could not reach Agora."}
        onSignedOut={() => undefined}
        onRemoved={() => undefined}
      />,
    );
  const { unmount } = open();
  // The same tab opens the Room again: the queue of what this person wrote outlives the view.
  return { ...api, live, close: unmount, reopen: open, sent: () => PostMessageBody.array().parse(api.bodies) };
}

/** A reply the test releases when it wants, to see what the page shows while the request is on its way. */
function held() {
  const { promise, resolve } = Promise.withResolvers<{ status: number; body: unknown } | Error>();
  return { reply: promise, release: resolve };
}

const composer = () => screen.getByRole("textbox", { name: "Message" });
const send = (text: string) => {
  fireEvent.change(composer(), { target: { value: text } });
  fireEvent.keyDown(composer(), { key: "Enter" });
};
const textsOnScreen = () =>
  screen.queryAllByRole("article").map((article) => within(article).getByTestId("message-text").textContent);

// fails if: the queue drops the bubble when the POST answers, while its event still waits for the gap before it
it("a sent message whose seq skips ahead stays on screen until the read of the gap answers", async () => {
  const posted = held();
  const gap = held();
  const api = renderRoom({
    [EVENTS]: page([message(1, BEA_ID, "first")], 1),
    [MESSAGES]: posted.reply,
    [`${EVENTS}?after=1`]: gap.reply,
  });
  await screen.findByText("first");

  send("hello gap");
  expect(textsOnScreen()).toEqual(["first", "hello gap"]);
  await waitFor(() => expect(api.sent()).toHaveLength(1));
  const [sent] = api.sent();
  // Bea's message at seq 2 has not arrived yet: the seq of this one leaves a gap.
  posted.release({ status: 201, body: { ...message(3, ADA.id, "hello gap"), eventId: sent?.eventId } });
  await waitFor(() => expect(api.requests).toContain(`GET ${EVENTS}?after=1`));
  await act(() => Promise.resolve());

  expect(textsOnScreen()).toEqual(["first", "hello gap"]);
  gap.release(
    page([message(2, BEA_ID, "from Bea"), { ...message(3, ADA.id, "hello gap"), eventId: sent?.eventId }], 3),
  );
  expect(await screen.findByText("from Bea")).toBeVisible();
  expect(textsOnScreen()).toEqual(["first", "from Bea", "hello gap"]);
});

// fails if: a failed read of the gap leaves the sent message off the screen until the next event of the Room
it("a sent message whose seq skips ahead stays on screen when the read of the gap fails", async () => {
  const posted = held();
  const api = renderRoom({
    [EVENTS]: page([message(1, BEA_ID, "first")], 1),
    [MESSAGES]: posted.reply,
    [`${EVENTS}?after=1`]: unavailable,
  });
  await screen.findByText("first");

  send("hello gap");
  await waitFor(() => expect(api.sent()).toHaveLength(1));
  const [sent] = api.sent();
  posted.release({ status: 201, body: { ...message(3, ADA.id, "hello gap"), eventId: sent?.eventId } });
  await waitFor(() => expect(api.requests).toContain(`GET ${EVENTS}?after=1`));
  await act(() => Promise.resolve());

  expect(textsOnScreen()).toEqual(["first", "hello gap"]);
  expect(screen.queryByText("Not sent")).toBeNull();
});

// fails if: with the history failed the stored message never shows, or the queue sends it again; or a quick send
// blinks Sending… before one second (#111)
it("with the history failed, a sent message stays on screen as sent, says Sending… only after one second, and is posted once", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const posted = held();
  const api = renderRoom({ [EVENTS]: unavailable, [MESSAGES]: posted.reply });
  await screen.findByRole("alert");

  send("Hello after failure");
  await waitFor(() => expect(api.sent()).toHaveLength(1));
  expect(screen.queryByText("Sending…")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(screen.getByText("Sending…")).toBeVisible();
  const [sent] = api.sent();
  // The Room has four events this tab could not load: seq 5 is not the next one it knows.
  posted.release({ status: 201, body: { ...message(5, ADA.id, "Hello after failure"), eventId: sent?.eventId } });
  await waitFor(() => expect(screen.queryByText("Sending…")).toBeNull());
  await act(() => vi.advanceTimersByTimeAsync(60_000));

  expect(textsOnScreen()).toEqual(["Hello after failure"]);
  expect(screen.queryByText("Not sent")).toBeNull();
  expect(api.requests.filter((request) => request === MESSAGES)).toHaveLength(1);
});

// fails if: the bubble of the sent message and the event the log confirms it with both show
it("a sent message the realtime log confirms shows once", async () => {
  const posted = held();
  const api = renderRoom({
    [EVENTS]: page([message(1, BEA_ID, "first")], 1),
    [MESSAGES]: posted.reply,
    // The gap is filled by the realtime log instead.
    [`${EVENTS}?after=1`]: unavailable,
  });
  await screen.findByText("first");
  await waitFor(() => expect(api.live.opened.length).toBeGreaterThan(0));
  const source = api.live.latest();
  act(() => source.emit("ready", { rooms: [] }));

  send("only once");
  await waitFor(() => expect(api.sent()).toHaveLength(1));
  const [sent] = api.sent();
  const stored = { ...message(3, ADA.id, "only once"), eventId: sent?.eventId ?? "" };
  posted.release({ status: 201, body: stored });
  await waitFor(() => expect(api.requests).toContain(`GET ${EVENTS}?after=1`));
  act(() => source.emit("room.event", { roomId: ROOM.id, event: message(2, BEA_ID, "from Bea") }, "2"));
  act(() => source.emit("room.event", { roomId: ROOM.id, event: stored }, "3"));

  await screen.findByText("from Bea");
  expect(textsOnScreen()).toEqual(["first", "from Bea", "only once"]);
});

// fails if: an older page of the history does not confirm the sent message, so it shows twice: in its place and at the end
it("a sent message stored while the Room was closed shows once, in its place, when the older history reaches it", async () => {
  const posted = held();
  const older = held();
  const recent = Array.from({ length: 50 }, (_, i) => message(i + 3, BEA_ID, `recent ${i + 3}`));
  const api = renderRoom({
    [EVENTS]: [page([message(1, BEA_ID, "first")], 1), page(recent, 52)],
    [MESSAGES]: posted.reply,
    [`${EVENTS}?before=3`]: older.reply,
  });
  await screen.findByText("first");

  send("mine");
  await waitFor(() => expect(api.sent()).toHaveLength(1));
  const [sent] = api.sent();
  const stored = { ...message(2, ADA.id, "mine"), eventId: sent?.eventId ?? "" };
  // The Room closes before the API answers; the answer stores the message at seq 2.
  api.close();
  await act(async () => posted.release({ status: 201, body: stored }));

  api.reopen();
  await screen.findByText("recent 52");
  fireEvent.scroll(screen.getByRole("log", { name: "Conversation" }), { target: { scrollTop: 0 } });
  older.release(page([message(1, BEA_ID, "first"), stored], 52));

  expect(await screen.findByText("first")).toBeVisible();
  expect(textsOnScreen()).toEqual(["first", "mine", ...recent.map((event) => event.payload.text)]);
});
