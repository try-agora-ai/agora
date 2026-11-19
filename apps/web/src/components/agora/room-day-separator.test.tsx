import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// pen.dev: Conversation / Day separator (design/92-day-separator/). The day is the reader's: these tests read the Room
// in São Paulo (UTC-3), so a day taken in UTC puts the separators elsewhere.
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
// Saturday, October 17, 2026, at noon in São Paulo.
const NOW = "2026-10-17T15:00:00.000Z";

const message = (seq: number, text: string, createdAt: string) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author: { type: "user", id: BEA_ID },
  payload: { text },
  createdAt,
});
const page = (events: unknown[], lastSeq: number) => ({ status: 200, body: { events, lastSeq } });

beforeEach(() => {
  vi.stubEnv("TZ", "America/Sao_Paulo");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
});

afterEach(() => {
  vi.useRealTimers();
});

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0]) {
  const api = fakeApiFetch(routes);
  const live = fakeRealtime();
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={ROOM}
      workspaceName="Acme"
      user={ADA}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return api;
}

const conversation = () => screen.getByRole("log", { name: "Conversation" });
/** The conversation from the top, each day separator as `— <day>` and each message as its text. */
const reading = () =>
  Array.from(conversation().querySelectorAll<HTMLElement>("hr, article")).map((item) =>
    item.tagName === "ARTICLE"
      ? within(item).getByTestId("message-text").textContent
      : `— ${item.getAttribute("aria-label")}`,
  );

// fails if: messages of the same day get a separator between them, or a screen reader does not meet it as a separator
// named by the day
it("messages of the same day have one separator, above the first, read as a separator named by the day", async () => {
  renderRoom({
    [EVENTS]: page(
      [message(1, "first", "2026-10-17T11:00:00.000Z"), message(2, "second", "2026-10-17T14:00:00.000Z")],
      2,
    ),
  });

  await screen.findByText("second");
  expect(reading()).toEqual(["— Today", "first", "second"]);
  expect(
    within(conversation())
      .getAllByRole("separator")
      .map((separator) => separator.getAttribute("aria-label")),
  ).toEqual(["Today"]);
  expect(within(conversation()).getByRole("separator", { name: "Today" })).toBeInTheDocument();
});

// fails if: two messages of different days have no separator between them, or the day is taken in UTC
it("between messages of different days in the reader's time zone a separator says the day", async () => {
  renderRoom({
    [EVENTS]: page(
      [
        // 23:30 and 00:30 in São Paulo: the same day in UTC, two days for the reader.
        message(1, "late", "2026-10-17T02:30:00.000Z"),
        message(2, "early", "2026-10-17T03:30:00.000Z"),
      ],
      2,
    ),
  });

  await screen.findByText("early");
  expect(reading()).toEqual(["— Yesterday", "late", "— Today", "early"]);
});

// fails if: an older day reads other than its weekday and date, or a day of another year loses its year
it("an older day reads as its weekday and date, with the year when it is not this year", async () => {
  renderRoom({
    [EVENTS]: page(
      [message(1, "last year", "2025-10-14T15:00:00.000Z"), message(2, "this week", "2026-10-14T15:00:00.000Z")],
      2,
    ),
  });

  await screen.findByText("this week");
  expect(reading()).toEqual(["— Tuesday, October 14, 2025", "last year", "— Wednesday, October 14", "this week"]);
});

// fails if: the older history loaded above keeps the separator of the page that was on top, or gets none of its own
it("loading older messages above puts each separator before the first message of its day, once", async () => {
  renderRoom({
    [EVENTS]: page(
      [message(3, "third", "2026-10-17T12:00:00.000Z"), message(4, "fourth", "2026-10-17T13:00:00.000Z")],
      4,
    ),
    [`${EVENTS}?before=3`]: page(
      [message(1, "first", "2026-10-16T12:00:00.000Z"), message(2, "second", "2026-10-17T11:00:00.000Z")],
      4,
    ),
  });
  await screen.findByText("fourth");
  expect(reading()).toEqual(["— Today", "third", "fourth"]);

  fireEvent.scroll(conversation(), { target: { scrollTop: 0 } });

  await screen.findByText("first");
  expect(reading()).toEqual(["— Yesterday", "first", "— Today", "second", "third", "fourth"]);
});

// fails if: a message being sent after yesterday's conversation shows under yesterday
it("a message being sent after yesterday's conversation shows under Today", async () => {
  const post = Promise.withResolvers<{ status: number; body: unknown } | Error>();
  renderRoom({
    [EVENTS]: page([message(1, "yesterday", "2026-10-16T12:00:00.000Z")], 1),
    [MESSAGES]: post.promise,
  });
  await screen.findByText("yesterday");
  const composer = screen.getByRole("textbox", { name: "Message" });

  fireEvent.change(composer, { target: { value: "today" } });
  fireEvent.keyDown(composer, { key: "Enter" });

  await waitFor(() => expect(reading()).toEqual(["— Yesterday", "yesterday", "— Today", "today"]));
});
