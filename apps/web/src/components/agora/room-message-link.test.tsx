import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #1233: a Room opened by a message's link opens at that message, marked, even before the most recent page, and
// counts as read only what has shown since.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const BEA = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ROOM = {
  id: ROOM_ID,
  name: "Launch",
  createdAt: "2026-10-02T10:00:00.000Z",
  lastSeq: 60,
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA, name: "Bea", role: "member" as const },
  ],
  agents: [],
};
const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const message = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  createdAt: "2026-10-02T10:00:00.000Z",
  type: "message.posted",
  author: { type: "user", id: BEA },
  payload: { text: `message ${seq}` },
});
const page = (from: number, to: number) => ({
  status: 200,
  body: { events: Array.from({ length: to - from + 1 }, (_, at) => message(from + at)), lastSeq: 60 },
});

let scrolled: Array<string | null> = [];

beforeEach(() => {
  scrolled = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.getAttribute("data-seq"));
  };
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function openAt(seq: number | undefined) {
  const api = fakeApiFetch({
    [EVENTS]: page(11, 60),
    [`${EVENTS}?before=11`]: page(1, 10),
    [`/api/rooms/${ROOM_ID}/knowledge`]: { status: 200, body: { brought: [], required: [] } },
    [`/api/rooms/${ROOM_ID}/collections`]: { status: 200, body: { collections: [] } },
  });
  const live = fakeRealtime();
  const seen = vi.fn(async (_seq: number) => true);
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
      onSeen={seen}
      openAt={seq}
    />,
  );
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  act(() => live.latest().emit("ready", { rooms: [] }));
  await screen.findByText("message 60");
  return { api, seen, log: screen.getByRole("log", { name: "Conversation" }) };
}

/**
 * The conversation's box, which jsdom does not lay out: 400 px of a 5,000 px log, scrolled to `scrollTop`; the
 * messages up to `visibleUpTo` start on screen, the ones after below it.
 */
function laidOut(log: HTMLElement, visibleUpTo: number) {
  const box = { scrollTop: 0, visibleUpTo };
  Object.defineProperty(log, "scrollHeight", { configurable: true, value: 5_000 });
  Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
  Object.defineProperty(log, "scrollTop", {
    configurable: true,
    get: () => box.scrollTop,
    set: (value: number) => {
      box.scrollTop = value;
    },
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const seq = this.getAttribute("data-seq");
    const top = this === log ? 0 : seq !== null && Number(seq) <= box.visibleUpTo ? 100 : 900;
    return new DOMRect(0, top, 0, this === log ? 400 : 40);
  });
  return box;
}

// fails if: the link opens the Room at its end, or the message before the most recent page is neither loaded nor marked
it("a link to an old message loads the history down to it, scrolls to it and marks it", async () => {
  const { api } = await openAt(5);

  await waitFor(() => expect(document.querySelector('[data-highlighted="true"]')?.getAttribute("data-seq")).toBe("5"));
  expect(scrolled).toContain("5");
  expect(api.requests).toContain(`GET ${EVENTS}?before=11`);
  // Contiguous from the first page to the end: no hole, nothing twice.
  const seqs = [...document.querySelectorAll<HTMLElement>("article[data-seq]")].map((article) =>
    Number(article.dataset.seq),
  );
  expect(seqs).toEqual(Array.from({ length: 60 }, (_, at) => at + 1));
  // Still marked past a quote's moment (#19, 1.5 s): "for a few seconds".
  await act(() => new Promise((resolve) => setTimeout(resolve, 2_000)));
  expect(document.querySelector('[data-highlighted="true"]')?.getAttribute("data-seq")).toBe("5");
});

// fails if: opening at a message reads the Room to its end, what came after and never showed
it("opened at a message, only what showed is read, and the rest once the person reaches the end", async () => {
  const { seen, log } = await openAt(5);
  const box = laidOut(log, 7);
  await waitFor(() => expect(document.querySelector('[data-highlighted="true"]')).not.toBeNull());

  fireEvent(log, new Event("scrollend"));
  await waitFor(() => expect(seen).toHaveBeenCalled(), { timeout: 3_000 });
  expect(seen.mock.calls.map(([seq]) => seq)).toEqual([7]);

  box.scrollTop = 4_600;
  box.visibleUpTo = 60;
  fireEvent.scroll(log);
  await waitFor(() => expect(seen.mock.calls.map(([seq]) => seq)).toEqual([7, 60]), { timeout: 3_000 });
});

// fails if: close to the end, with the last message still below the screen, the whole Room counts as read
it("near the end, the last message counts only once it shows", async () => {
  const { seen, log } = await openAt(5);
  const box = laidOut(log, 7);
  await waitFor(() => expect(document.querySelector('[data-highlighted="true"]')).not.toBeNull());
  fireEvent(log, new Event("scrollend"));

  box.scrollTop = 4_560;
  box.visibleUpTo = 59;
  fireEvent.scroll(log);
  await waitFor(() => expect(seen.mock.calls.map(([seq]) => seq)).toEqual([59]), { timeout: 3_000 });

  box.visibleUpTo = 60;
  fireEvent.scroll(log);
  await waitFor(() => expect(seen.mock.calls.map(([seq]) => seq)).toEqual([59, 60]), { timeout: 3_000 });
});

// fails if: the Room opened at its end stops reading up to its last message
it("a Room opened without a link reads up to its end, as before", async () => {
  const { seen } = await openAt(undefined);
  await waitFor(() => expect(seen.mock.calls.map(([seq]) => seq)).toEqual([60]), { timeout: 3_000 });
  expect(document.querySelector('[data-highlighted="true"]')).toBeNull();
});
