import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { NO_ROOMS, ROOM_B, renderApp, roomDetail, SIGNED_IN, sidebar } from "../testing/render-app.tsx";

// ADR-0126: "Waiting on you" in Work: its link in the sidebar with the count of what needs the person (updates are
// not counted), and its page, whose "Mark all read" reads each Room with updates up to its last seq.

const ROOM = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const RUN = "run_0199e5c2-7f3a-7b4c-8d5e-6f708192a3f1";
const DARA = { id: "agent_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Dara" };
const update = {
  roomId: ROOM,
  roomName: "weekly-sync",
  directWith: null,
  lastSeq: 14,
  firstUnreadSeq: 9,
  unread: 2,
  count: 2,
  people: ["Bea"],
  story: [{ name: "Bea", text: "@Ada can you check?" }],
  lastAt: new Date().toISOString(),
};
const failure = {
  roomId: ROOM,
  roomName: "weekly-sync",
  agent: DARA,
  status: "failed",
  runId: RUN,
  count: 2,
  lastAt: new Date().toISOString(),
};
const WAITING = {
  status: 200,
  body: {
    approvals: [],
    agentsWaiting: [],
    failures: [failure],
    mentions: [],
    updates: [update],
    needsYou: 1,
    updatesSinceYouLeft: 2,
  },
};
const READ = { status: 200, body: { ...WAITING.body, updates: [{ ...update, unread: 0 }], updatesSinceYouLeft: 0 } };

// fails if: the sidebar counts updates, the page does not show what needs the person, or "Mark all read" and "Retry"
// do not reach the Room's read marker and the run
it("counts only what needs the person in the sidebar, and marks all read and retries from its page", async () => {
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": NO_ROOMS,
    "/api/waiting": [WAITING, WAITING, WAITING, READ, READ, READ],
    "/api/push": { status: 200, body: { available: false } },
    [`POST /api/rooms/${ROOM}/read`]: { status: 204, body: null },
    [`POST /api/rooms/${ROOM}/runs/${RUN}/retry`]: { status: 201, body: { runId: RUN } },
  });
  expect(await screen.findByRole("list", { name: "Rooms" })).toBeInTheDocument();
  const link = await within(sidebar()).findByRole("link", { name: /^Waiting on you\s*1\s*waiting$/ });

  fireEvent.click(link);
  expect(await screen.findByRole("heading", { name: "Waiting on you", level: 1 })).toBeTruthy();
  expect(await screen.findByText(/Dara couldn't respond 2× in #weekly-sync/)).toBeTruthy();
  expect(screen.getByRole("button", { name: /#weekly-sync/ })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));
  await waitFor(() => expect(api.requests).toContain(`POST /api/rooms/${ROOM}/read`));
  const marked = api.bodies.find((body) => typeof body === "object" && body !== null && "seq" in body);
  expect(marked).toEqual({ seq: 14 });

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(api.requests).toContain(`POST /api/rooms/${ROOM}/runs/${RUN}/retry`));
});

// fails if: reading a Room with direct mentions (#1156) leaves them in "Needs you" and its badge until the next poll
it("reading the Room of a direct mention takes it off the badge at once", async () => {
  const mentioned = {
    status: 200,
    body: {
      ...WAITING.body,
      failures: [],
      updates: [],
      mentions: [
        {
          roomId: ROOM_B.id,
          roomName: ROOM_B.name,
          firstSeq: 2,
          count: 1,
          mentionedBy: [{ type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9", name: "Bea" }],
          lastAt: new Date().toISOString(),
        },
      ],
      needsYou: 1,
    },
  };
  const clear = { status: 200, body: { ...mentioned.body, mentions: [], needsYou: 0 } };
  const message = (seq: number) => ({
    seq,
    eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
    type: "message.posted",
    author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9" },
    payload: { text: `message ${seq}` },
    createdAt: "2026-10-02T10:00:00.000Z",
  });
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": { status: 200, body: { rooms: [{ ...ROOM_B, mentioned: true }] } },
    "/api/waiting": [mentioned, clear, clear, clear],
    "/api/push": { status: 200, body: { available: false } },
    [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
    [`/api/rooms/${ROOM_B.id}/events`]: { status: 200, body: { events: [message(1), message(2)], lastSeq: 2 } },
    [`POST /api/rooms/${ROOM_B.id}/read`]: { status: 204, body: null },
  });
  expect(await screen.findByRole("list", { name: "Rooms" })).toBeInTheDocument();
  await within(sidebar()).findByRole("link", { name: /^Waiting on you\s*1\s*waiting$/ });

  fireEvent.click(await screen.findByRole("link", { name: /^Design team/ }));
  await waitFor(() => expect(api.requests).toContain(`POST /api/rooms/${ROOM_B.id}/read`));

  expect(await within(sidebar()).findByRole("link", { name: /^Waiting on you$/ })).toBeTruthy();
});

// fails if: "Mark all read" leaves a direct message out (#1161), or leaves its badge in the sidebar until the next poll
it("marks a direct message read from Waiting on you, and its badge in the sidebar with it", async () => {
  const DIRECT = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c9";
  const BEA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9", name: "Bea" };
  const direct = {
    roomId: DIRECT,
    roomName: null,
    directWith: BEA,
    lastSeq: 3,
    firstUnreadSeq: 2,
    unread: 2,
    count: 2,
    people: ["Bea"],
    story: [{ name: "Bea", text: "Lunch?" }],
    lastAt: new Date().toISOString(),
  };
  const unread = {
    status: 200,
    body: { ...WAITING.body, failures: [], updates: [direct], needsYou: 0, updatesSinceYouLeft: 2 },
  };
  const read = { status: 200, body: { ...unread.body, updates: [], updatesSinceYouLeft: 0 } };
  const list = (count: number) => ({
    status: 200,
    body: { directMessages: [{ id: DIRECT, with: BEA, lastActivityAt: new Date().toISOString(), unread: count }] },
  });
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": NO_ROOMS,
    "/api/waiting": [unread, unread, unread, read, read, read],
    "/api/direct-messages": [list(2), list(0), list(0), list(0)],
    "/api/push": { status: 200, body: { available: false } },
    [`POST /api/rooms/${DIRECT}/read`]: { status: 204, body: null },
  });
  expect(await screen.findByRole("list", { name: "Direct messages" })).toBeInTheDocument();
  expect(await within(sidebar()).findByText("unread direct messages", { exact: false })).toBeTruthy();
  fireEvent.click(await within(sidebar()).findByRole("link", { name: /^Waiting on you/ }));
  expect(await screen.findByRole("button", { name: /^Bea/ })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Mark all read" }));

  await waitFor(() => expect(api.requests).toContain(`POST /api/rooms/${DIRECT}/read`));
  expect(api.bodies).toContainEqual({ seq: 3 });
  await waitFor(() => expect(within(sidebar()).queryByText("unread direct messages", { exact: false })).toBeNull());
});

// fails if: "Mark all read" clears a direct message's badge although the server refused the read (#1161)
it("keeps a direct message's badge when its read was refused", async () => {
  const DIRECT = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c9";
  const BEA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9", name: "Bea" };
  const unread = {
    status: 200,
    body: {
      ...WAITING.body,
      failures: [],
      updates: [
        {
          roomId: DIRECT,
          roomName: null,
          directWith: BEA,
          lastSeq: 3,
          firstUnreadSeq: 2,
          unread: 2,
          count: 2,
          people: ["Bea"],
          story: [{ name: "Bea", text: "Lunch?" }],
          lastAt: new Date().toISOString(),
        },
      ],
      needsYou: 0,
      updatesSinceYouLeft: 2,
    },
  };
  const list = {
    status: 200,
    body: { directMessages: [{ id: DIRECT, with: BEA, lastActivityAt: new Date().toISOString(), unread: 2 }] },
  };
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": NO_ROOMS,
    "/api/waiting": [unread, unread, unread, unread, unread],
    "/api/direct-messages": [list, list, list, list],
    "/api/push": { status: 200, body: { available: false } },
    [`POST /api/rooms/${DIRECT}/read`]: { status: 500, body: { type: "about:blank", title: "Error", status: 500 } },
  });
  expect(await screen.findByRole("list", { name: "Direct messages" })).toBeInTheDocument();
  fireEvent.click(await within(sidebar()).findByRole("link", { name: /^Waiting on you/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Mark all read" }));

  await waitFor(() => expect(api.requests).toContain(`POST /api/rooms/${DIRECT}/read`));
  await waitFor(() => expect(api.requests.filter((each) => each.endsWith("/api/waiting")).length).toBeGreaterThan(1));
  expect(within(sidebar()).getByText("unread direct messages", { exact: false }).parentElement).toHaveTextContent("2");
});
