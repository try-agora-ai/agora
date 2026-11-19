import type { RoomEvent } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { ROOM_A, USER } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

const EVENTS = `/api/rooms/${ROOM_A.id}/events`;
const message: RoomEvent = {
  seq: 1,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
  type: "message.posted",
  author: { type: "user", id: USER.id },
  payload: { text: "The original message" },
  createdAt: "2026-10-02T10:00:00.000Z",
};
const page = (events: RoomEvent[], lastSeq: number) => ({ status: 200, body: { events, lastSeq } });

function reactionHistory(count: number) {
  const events: RoomEvent[] = [
    message,
    ...Array.from(
      { length: count },
      (_, index): RoomEvent => ({
        seq: index + 2,
        eventId: `0199e5c2-7f3a-7b4c-8d5e-${(index + 2).toString().padStart(12, "0")}`,
        type: "reaction.changed",
        author: { type: "user", id: USER.id },
        payload: { messageSeq: 1, emoji: "✅" },
        createdAt: "2026-10-02T10:00:00.000Z",
      }),
    ),
  ];
  const routes: Parameters<typeof fakeApiFetch>[0] = { [EVENTS]: page(events.slice(-50), count + 1) };
  for (let end = events.length - 50; end > 0; end -= 50) {
    routes[`${EVENTS}?before=${end + 1}`] = page(events.slice(Math.max(0, end - 50), end), count + 1);
  }
  return { routes, lastSeq: count + 1, events };
}

function openRoom(routes: Parameters<typeof fakeApiFetch>[0], lastSeq: number) {
  const api = fakeApiFetch({
    [`/api/rooms/${ROOM_A.id}/knowledge`]: { status: 200, body: { brought: [], required: [] } },
    [`/api/rooms/${ROOM_A.id}/collections`]: { status: 200, body: { collections: [] } },
    [`/api/rooms/${ROOM_A.id}/runs/attention`]: { status: 200, body: { runs: [] } },
    [`/api/rooms/${ROOM_A.id}/reactions?seqs=1`]: {
      status: 200,
      body: { lastSeq, reactions: [{ messageSeq: 1, userId: USER.id, emoji: "✅" }] },
    },
    ...routes,
  });
  const live = fakeRealtime();
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={{ ...ROOM_A, members: [{ userId: USER.id, name: USER.name, role: "admin" }] }}
      workspaceName="Acme"
      user={USER}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return api;
}

// fails if: hidden reaction pages leave the conversation empty with no scroll event to request its messages
it.each([
  { reactions: 52, pages: 2 },
  { reactions: 152, pages: 4 },
])(
  "opening one message followed by $reactions reactions finds its message without scrolling",
  async ({ reactions, pages }) => {
    const history = reactionHistory(reactions);
    const api = openRoom(history.routes, history.lastSeq);
    expect(await screen.findByText("The original message")).toBeVisible();
    expect(await screen.findByRole("button", { name: "✅ 1 reaction, including you. Remove reaction" })).toBeVisible();
    expect(api.requests.filter((request) => request.startsWith(`GET ${EVENTS}`))).toHaveLength(pages);
    expect(screen.getAllByRole("article")).toHaveLength(1);
  },
);

// fails if: a failed invisible page is retried forever instead of leaving an accessible retry
it("an invisible page that fails stops loading until the person retries", async () => {
  const history = reactionHistory(52);
  const api = openRoom(
    {
      ...history.routes,
      [`${EVENTS}?before=4`]: [
        { status: 503, body: { type: "about:blank", title: "Unavailable", status: 503, code: "unavailable" } },
        page(history.events.slice(0, 3), 53),
      ],
    },
    53,
  );
  expect(await screen.findByText("Couldn’t load earlier messages.")).toBeVisible();
  expect(api.requests.filter((request) => request === `GET ${EVENTS}?before=4`)).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("The original message")).toBeVisible();
  await waitFor(() => expect(screen.queryByText("Couldn’t load earlier messages.")).toBeNull());
  expect(api.requests.filter((request) => request === `GET ${EVENTS}?before=4`)).toHaveLength(2);
});

// fails if: reaching the start without a message keeps requesting pages that cannot exist
it("a history without messages stops at the start of the log", async () => {
  const renamed: RoomEvent = {
    ...message,
    type: "room.renamed",
    author: { type: "user", id: USER.id },
    payload: { name: "Launch" },
  };
  const api = openRoom({ [EVENTS]: page([renamed], 1) }, 1);
  expect(await screen.findByText("This is the start of Launch")).toBeVisible();
  expect(api.requests.filter((request) => request.startsWith(`GET ${EVENTS}`))).toEqual([`GET ${EVENTS}`]);
});

// fails if: reaction pagination also prefetches visible system-only history before the person scrolls
it("visible system lines keep scroll pagination and learn the author only after the older page arrives", async () => {
  const older = Promise.withResolvers<{ status: number; body: unknown }>();
  const authorId = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7";
  const renamed: RoomEvent = {
    ...message,
    seq: 51,
    type: "room.renamed",
    author: { type: "user", id: authorId },
    payload: { name: "Launch" },
  };
  const added: RoomEvent = {
    ...message,
    seq: 50,
    type: "member.added",
    author: { type: "user", id: USER.id },
    payload: { userId: authorId, name: "Xavier Lima" },
  };
  const api = openRoom({ [EVENTS]: page([renamed], 51), [`${EVENTS}?before=51`]: older.promise }, 51);
  try {
    expect(await screen.findByText("Someone renamed the Room to Launch")).toBeVisible();
    expect(api.requests.filter((request) => request === `GET ${EVENTS}?before=51`)).toEqual([]);
    fireEvent.scroll(screen.getByRole("log", { name: "Conversation" }));
    await waitFor(() =>
      expect(api.requests.filter((request) => request === `GET ${EVENTS}?before=51`)).toHaveLength(1),
    );
    expect(screen.getByText("Someone renamed the Room to Launch")).toBeVisible();
    await act(async () => {
      older.resolve(page([added], 51));
    });
    expect(await screen.findByText("Xavier Lima renamed the Room to Launch")).toBeVisible();
    expect(screen.queryByText("Someone renamed the Room to Launch")).toBeNull();
  } finally {
    await act(async () => {
      older.resolve(page([added], 51));
    });
  }
});
