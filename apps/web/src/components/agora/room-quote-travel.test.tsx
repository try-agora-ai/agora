import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #468: the lines of the conversation off screen have guessed heights, so the way from a quote to its request ends
// with the request put in the middle again, at once; and the scroll on the way, which starts from the end, does not
// keep the conversation at the end.

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const ATLAS = "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const ROOM = {
  id: ROOM_ID,
  name: "Launch",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [{ userId: ADA.id, name: ADA.name, role: "admin" as const }],
  agents: [{ agentId: ATLAS, name: "Atlas", archived: false }],
};
const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const envelope = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  createdAt: "2026-10-02T10:00:00.000Z",
});
const HISTORY = {
  status: 200,
  body: {
    events: [
      {
        ...envelope(1),
        type: "message.posted",
        author: { type: "user", id: ADA.id },
        payload: { text: "What ships?" },
      },
      {
        ...envelope(2),
        type: "message.posted",
        author: { type: "agent", id: ATLAS },
        payload: { text: "Friday.", replyToSeq: 1 },
      },
    ],
    lastSeq: 2,
  },
};

/** What each scroll into view was asked: the seq of the element and how. */
let scrolled: Array<{ seq: string | null; options: unknown }> = [];
let resized: () => void = () => undefined;

beforeEach(() => {
  scrolled = [];
  Element.prototype.scrollIntoView = function (this: Element, options?: unknown) {
    scrolled.push({ seq: this.getAttribute("data-seq"), options });
  };
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe = () => undefined;
      disconnect = () => undefined;
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function openRoom() {
  const api = fakeApiFetch({
    [EVENTS]: HISTORY,
    [`/api/rooms/${ROOM_ID}/knowledge`]: { status: 200, body: { brought: [], required: [] } },
    [`/api/rooms/${ROOM_ID}/collections`]: { status: 200, body: { collections: [] } },
  });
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
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  act(() => live.latest().emit("ready", { rooms: [] }));
  await screen.findByText("Friday.");
  return screen.getByRole("log", { name: "Conversation" });
}

/** The conversation's box, which jsdom does not lay out: at its end, 1,000 px tall in 400. */
function atTheEnd(log: HTMLElement) {
  const box = { scrollHeight: 1000, scrollTop: 600 };
  Object.defineProperty(log, "scrollHeight", { configurable: true, get: () => box.scrollHeight });
  Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
  Object.defineProperty(log, "scrollTop", {
    configurable: true,
    get: () => box.scrollTop,
    set: (value: number) => {
      box.scrollTop = value;
    },
  });
  fireEvent.scroll(log);
  return box;
}

const goToRequest = () => fireEvent.click(screen.getByRole("button", { name: /^Go to the request of Ada Lovelace/ }));

// fails if: the smooth scroll that ends beside the request, the lines between only guessed, is left there
it("once the smooth scroll to a quoted request ends, the request is put in the middle again at once, and only then", async () => {
  const log = await openRoom();

  goToRequest();
  await waitFor(() => expect(scrolled).toHaveLength(1));
  fireEvent(log, new Event("scrollend"));
  fireEvent(log, new Event("scrollend"));

  expect(scrolled).toEqual([
    { seq: "1", options: { block: "center", behavior: "smooth" } },
    { seq: "1", options: { block: "center", behavior: "instant" } },
  ]);
});

// fails if: a scroll the person makes after the mark of the request is gone takes them back to the request
it("a scroll that ends after the request's mark is gone stays where the person took it", async () => {
  const log = await openRoom();
  goToRequest();
  await waitFor(() => expect(scrolled).toHaveLength(1));

  await waitFor(() => expect(document.querySelector('[data-highlighted="true"]')).toBeNull(), { timeout: 3_000 });
  fireEvent(log, new Event("scrollend"));

  expect(scrolled).toHaveLength(1);
});

// fails if: the first scroll on the way, still at the end, keeps the conversation at the end and stops the way there
it("on the way to a quoted request, a scroll from the end does not keep the conversation at the end", async () => {
  const log = await openRoom();
  const box = atTheEnd(log);
  goToRequest();
  await waitFor(() => expect(scrolled).toHaveLength(1));

  fireEvent.scroll(log);
  box.scrollHeight = 999;
  act(() => resized());

  expect(box.scrollTop).toBe(600);
});
