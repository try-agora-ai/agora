import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { openSidebarArea } from "@/testing/sidebar-area.ts";
import { ROOM_A, ROOM_B, renderApp, roomDetail, SIGNED_IN, USER, WORKSPACE } from "../testing/render-app.tsx";

const listed = (mentionedB: boolean) => ({
  status: 200,
  body: { rooms: [ROOM_A, { ...ROOM_B, mentioned: mentionedB }] },
});
const message = (seq: number) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type: "message.posted",
  author: { type: "user", id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9" },
  payload: { text: `message ${seq}` },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const NO_CONTENT = { status: 204, body: null };

afterEach(() => {
  vi.useRealTimers();
});

/** The Rooms of the sidebar that show the "@" of a mention. */
const marked = () =>
  within(screen.getByRole("list", { name: "Rooms" }))
    .getAllByRole("link")
    .filter((link) => within(link).queryByRole("img", { name: "Mentioned" }) !== null)
    .map((link) => link.getAttribute("href"));

// fails if: the list does not show "@" beside a Room with a mention the person has not seen
it("a Room with a mention not seen yet shows @ beside its name, and the others do not", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": listed(true) });

  expect(await screen.findByRole("link", { name: "Design team Mentioned" })).toBeVisible();
  expect(marked()).toEqual([`/rooms/${ROOM_B.id}`]);
});

// fails if: opening the Room does not clear the mark, or does not tell the API up to which seq it was seen
it("opening the Room clears the @ and marks it read up to its last message", async () => {
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": listed(true),
    [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
    [`/api/rooms/${ROOM_B.id}/events`]: { status: 200, body: { events: [message(1), message(2)], lastSeq: 2 } },
    [`POST /api/rooms/${ROOM_B.id}/read`]: NO_CONTENT,
  });

  fireEvent.click(await screen.findByRole("link", { name: "Design team Mentioned" }));

  expect(await screen.findByText("message 2")).toBeVisible();
  await waitFor(() => expect(marked()).toEqual([]));
  await waitFor(() => expect(api.requests).toContain(`POST /api/rooms/${ROOM_B.id}/read`));
  expect(api.bodies).toContainEqual({ seq: 2 });
});

// fails if: a mention arriving through the realtime connection needs a reload to show
it("with another Room open, a mention arriving live shows the @ without reloading", async () => {
  const { live } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": listed(false),
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("heading", { level: 1, name: "Product launch" });
  await waitFor(() => expect(live.opened).toHaveLength(1));
  expect(marked()).toEqual([]);

  act(() => live.latest().emit("room.mentioned", { roomId: ROOM_B.id }));

  expect(await screen.findByRole("link", { name: "Design team Mentioned" })).toBeVisible();
  // A mention in the Room already open and visible is seen at once: no mark.
  act(() => live.latest().emit("room.mentioned", { roomId: ROOM_A.id }));
  expect(marked()).toEqual([`/rooms/${ROOM_B.id}`]);
});

function held() {
  const { promise, resolve } = Promise.withResolvers<{ status: number; body: unknown } | Error>();
  return { reply: promise, release: resolve };
}
const reads = (requests: string[]) => requests.filter((request) => request === `POST /api/rooms/${ROOM_B.id}/read`);

// fails if: a list read before the Room was marked read, and answered after, puts the "@" back on the Room seen
it("the list answering after the Room was marked read does not bring back its @", async () => {
  const list = held();
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": list.reply,
      [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
      [`/api/rooms/${ROOM_B.id}/events`]: { status: 200, body: { events: [message(1), message(2)], lastSeq: 2 } },
      [`POST /api/rooms/${ROOM_B.id}/read`]: NO_CONTENT,
    },
    `/rooms/${ROOM_B.id}`,
  );
  expect(await screen.findByText("message 2")).toBeVisible();
  await waitFor(() => expect(reads(api.requests)).toHaveLength(1));

  await act(async () => list.release(listed(true)));

  expect(await screen.findByRole("link", { name: /^Design team/ })).toBeVisible();
  expect(marked()).toEqual([]);
});

// fails if: a failed read counts as told, so the API keeps the mention and nothing tries again
it("a read the API did not take is sent again when the tab shows again", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": listed(true),
      [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
      [`/api/rooms/${ROOM_B.id}/events`]: { status: 200, body: { events: [message(1), message(2)], lastSeq: 2 } },
      [`POST /api/rooms/${ROOM_B.id}/read`]: [new TypeError("Failed to fetch"), NO_CONTENT],
    },
    `/rooms/${ROOM_B.id}`,
  );
  expect(await screen.findByText("message 2")).toBeVisible();
  await waitFor(() => expect(reads(api.requests)).toHaveLength(1));

  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await waitFor(() => expect(reads(api.requests)).toHaveLength(2));
  expect(api.bodies.filter((body) => JSON.stringify(body) === '{"seq":2}')).toHaveLength(2);
  // Taken by the API: showing the tab again tells nothing new.
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(reads(api.requests)).toHaveLength(2);
});

// fails if: with the tab left visible and no new message, a read the API did not take is never sent again
it("a read the API did not take is sent again ten seconds later", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": listed(true),
      [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
      [`/api/rooms/${ROOM_B.id}/events`]: { status: 200, body: { events: [message(1), message(2)], lastSeq: 2 } },
      [`POST /api/rooms/${ROOM_B.id}/read`]: [{ status: 503, body: null }, NO_CONTENT],
    },
    `/rooms/${ROOM_B.id}`,
  );
  expect(await screen.findByText("message 2")).toBeVisible();
  await waitFor(() => expect(reads(api.requests)).toHaveLength(1));

  await act(() => vi.advanceTimersByTimeAsync(9_000));
  expect(reads(api.requests)).toHaveLength(1);
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  await waitFor(() => expect(reads(api.requests)).toHaveLength(2));
});

// fails if: a read the API did not take keeps counting the Room as seen after the person left it, and hides the @
// that every later list reports
it("a read the API did not take, with the Room left before the next try, lets the list show its @", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": [listed(true), listed(true)],
      [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
      [`/api/rooms/${ROOM_B.id}/events`]: { status: 200, body: { events: [message(1), message(2)], lastSeq: 2 } },
      [`POST /api/rooms/${ROOM_B.id}/read`]: { status: 503, body: null },
      "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
    },
    `/rooms/${ROOM_B.id}`,
  );
  expect(await screen.findByText("message 2")).toBeVisible();
  await waitFor(() => expect(reads(api.requests)).toHaveLength(1));
  expect(marked()).toEqual([]);

  await openSidebarArea("Library");
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });

  await waitFor(() => expect(api.requests.filter((request) => request === "GET /api/rooms")).toHaveLength(2));
  await openSidebarArea("Work");
  expect(await screen.findByRole("link", { name: "Design team Mentioned" })).toBeVisible();
  expect(reads(api.requests)).toHaveLength(1);
});

// fails if: a list asked before a mention arrived live, and answered after, takes the "@" of that mention away
it("a list asked before a live mention, and answered after it, keeps the @", async () => {
  const list = held();
  const { live } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": [listed(false), list.reply],
    [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
    [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
  });
  expect(await screen.findByRole("link", { name: "Design team" })).toBeVisible();
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });

  fireEvent.click(screen.getByRole("link", { name: "Product launch" }));
  await screen.findByRole("heading", { level: 1, name: "Product launch" });
  await waitFor(() => expect(live.opened).toHaveLength(1));
  act(() => live.latest().emit("room.mentioned", { roomId: ROOM_B.id }));
  expect(await screen.findByRole("link", { name: "Design team Mentioned" })).toBeVisible();

  await act(async () => list.release(listed(false)));

  expect(marked()).toEqual([`/rooms/${ROOM_B.id}`]);
});

const listReads = (requests: string[]) => requests.filter((request) => request === "GET /api/rooms");

// fails if: on the home screen, with no Room open and so no realtime connection, a new mention needs a reload
it("with no Room open, the list is read again every 30 seconds and shows a new @", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const { api, live } = renderApp({ "/api/me": SIGNED_IN, "/api/rooms": [listed(false), listed(true)] });
  expect(await screen.findByRole("link", { name: "Design team" })).toBeVisible();

  await act(() => vi.advanceTimersByTimeAsync(29_000));
  expect(listReads(api.requests)).toHaveLength(1);
  await act(() => vi.advanceTimersByTimeAsync(1_000));

  expect(await screen.findByRole("link", { name: "Design team Mentioned" })).toBeVisible();
  // The decision of #122 holds: the home screen opens no realtime connection.
  expect(live.opened).toHaveLength(0);
});

// fails if: coming back to the tab shows the list as it was when the person left
it("the list is read again when the tab is focused", async () => {
  const { live } = renderApp({ "/api/me": SIGNED_IN, "/api/rooms": [listed(false), listed(true)] });
  expect(await screen.findByRole("link", { name: "Design team" })).toBeVisible();

  act(() => {
    window.dispatchEvent(new Event("focus"));
  });

  expect(await screen.findByRole("link", { name: "Design team Mentioned" })).toBeVisible();
  expect(live.opened).toHaveLength(0);
});

// fails if: the list keeps being read while a Room is open, when its connection already brings the @
it("with a Room open, the list is not read every 30 seconds", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": listed(false),
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("heading", { level: 1, name: "Product launch" });

  await act(() => vi.advanceTimersByTimeAsync(90_000));

  expect(listReads(api.requests)).toHaveLength(1);
});

// #496: fails if: with a Room open, coming back to the tab keeps a list that another tab or device has changed since
it("with a Room open, the list is read again when the tab is focused", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": [listed(true), listed(false)],
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await screen.findByRole("link", { name: "Design team Mentioned" })).toBeVisible();

  act(() => {
    window.dispatchEvent(new Event("focus"));
  });

  await waitFor(() => expect(marked()).toEqual([]));
  expect(listReads(api.requests)).toHaveLength(2);
});

/** The Rooms that show the "@" in one tab of the two a test renders. */
const markedIn = (tab: HTMLElement) =>
  within(within(tab).getByRole("list", { name: "Rooms" }))
    .getAllByRole("link")
    .filter((link) => within(link).queryByRole("img", { name: "Mentioned" }) !== null)
    .map((link) => link.getAttribute("href"));

// #496: fails if: a mention read in one tab of the person stays marked in their other tab, which follows another Room
it("a mention read in another tab of the same person leaves this tab's list without its @", async () => {
  const first = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": [listed(true), listed(false)],
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await within(first.container).findByRole("link", { name: "Design team Mentioned" })).toBeVisible();

  const second = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": listed(true),
      [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
      [`/api/rooms/${ROOM_B.id}/events`]: { status: 200, body: { events: [message(1), message(2)], lastSeq: 2 } },
      [`POST /api/rooms/${ROOM_B.id}/read`]: NO_CONTENT,
    },
    `/rooms/${ROOM_B.id}`,
  );
  await waitFor(() => expect(reads(second.api.requests)).toHaveLength(1));

  await waitFor(() => expect(markedIn(first.container)).toEqual([]));
  expect(listReads(first.api.requests)).toHaveLength(2);
});

const GRACE = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6",
  name: "Grace Hopper",
  email: "grace@example.com",
  photoVersion: null,
};
const GLOBEX = { id: "workspace_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7", name: "Globex", slug: "globex-4d5e6f" };

// #496: fails if: a read by another person signed in on the browser, or by the same person in another workspace, clears
// this tab's mention
it.each([
  ["another person of the same workspace", GRACE, WORKSPACE],
  ["the same person in another workspace", USER, GLOBEX],
])("a mention read in a tab of %s leaves this tab's @", async (_, user, workspace) => {
  const first = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": [listed(true), listed(false)],
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: { status: 200, body: { events: [], lastSeq: 0 } },
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await within(first.container).findByRole("link", { name: "Design team Mentioned" })).toBeVisible();

  // Hears what the other tab tells, on that tab's own channel: once it has, this tab would have heard it too.
  const witness = new BroadcastChannel(`agora:room-read:${workspace.id}:${user.id}`);
  const told = new Promise((resolve) => {
    witness.onmessage = (event) => resolve(event.data);
  });
  const second = renderApp(
    {
      "/api/me": { status: 200, body: { user, workspace: { ...workspace, role: "member" } } },
      "/api/rooms": listed(true),
      [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
      [`/api/rooms/${ROOM_B.id}/events`]: { status: 200, body: { events: [message(1), message(2)], lastSeq: 2 } },
      [`POST /api/rooms/${ROOM_B.id}/read`]: NO_CONTENT,
    },
    `/rooms/${ROOM_B.id}`,
  );
  await waitFor(() => expect(reads(second.api.requests)).toHaveLength(1));
  expect(await told).toEqual({ userId: user.id, workspaceId: workspace.id, roomId: ROOM_B.id });
  witness.close();

  expect(markedIn(first.container)).toEqual([`/rooms/${ROOM_B.id}`]);
  expect(listReads(first.api.requests)).toHaveLength(1);
});
