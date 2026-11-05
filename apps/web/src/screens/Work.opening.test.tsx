import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import { rememberLastRoom } from "@/lib/last-room.ts";
import {
  NO_EVENTS,
  NO_ROOMS,
  ROOM_A,
  ROOM_B,
  ROOMS,
  renderApp,
  roomDetail,
  SIGNED_IN,
  sidebar,
  USER,
  WORKSPACE,
} from "@/testing/render-app.tsx";
import { openSidebarArea } from "@/testing/sidebar-area.ts";

type Reply = { status: number; body: unknown };

beforeEach(() => window.history.replaceState(null, "", "/"));

// fails if: switching Rooms waits for either the Room or its history before requesting the other.
it("switching Rooms requests the Room and its events before either answers", async () => {
  const room = Promise.withResolvers<Reply>();
  const events = Promise.withResolvers<Reply>();
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
      [`/api/rooms/${ROOM_B.id}`]: room.promise,
      [`/api/rooms/${ROOM_B.id}/events`]: events.promise,
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("textbox", { name: "Message" });
  fireEvent.click(await within(sidebar()).findByRole("link", { name: "Design team" }));

  await waitFor(() => expect(api.requests).toContain(`GET /api/rooms/${ROOM_B.id}`));
  await waitFor(() => expect(api.requests).toContain(`GET /api/rooms/${ROOM_B.id}/events`));

  await act(async () => events.resolve(NO_EVENTS));
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  await act(async () => room.resolve(roomDetail(ROOM_B)));
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Message" })).not.toBeNull());
  expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
  expect(api.requests.filter((request) => request === `GET /api/rooms/${ROOM_B.id}/events`)).toHaveLength(1);
});

const NOT_FOUND = { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } };

// fails if: a 401 from the remembered Room silently returns home instead of ending the session.
it("a remembered Room that returns 401 shows the sign-in page even when the list succeeds", async () => {
  rememberLastRoom(USER.id, WORKSPACE.id, ROOM_B.id);
  const room = Promise.withResolvers<Reply>();
  const { api, live } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": ROOMS,
    [`/api/rooms/${ROOM_B.id}`]: room.promise,
    [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
  });
  await within(await screen.findByRole("navigation", { name: "Sidebar" })).findByRole("link", { name: "Design team" });
  expect(api.requests).toContain(`GET /api/rooms/${ROOM_B.id}`);
  await act(async () =>
    room.resolve({
      status: 401,
      body: { type: "about:blank", title: "Unauthorized", status: 401, code: "unauthenticated" },
    }),
  );

  await waitFor(() => expect(screen.queryByRole("button", { name: "Sign in with Google" })).not.toBeNull());
  expect(screen.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
  expect(screen.queryByRole("navigation", { name: "Sidebar" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Choose a Room" })).toBeNull();
  expect(live.opened).toHaveLength(0);
});

// fails if: an unsolicited reopening failure replaces home with an error or keeps a Room selected.
it.each([
  ["503", { status: 503, body: {} }],
  ["a network failure", new TypeError("Failed to fetch")],
])("a remembered Room that returns %s silently leaves Work at home", async (_case, reply) => {
  rememberLastRoom(USER.id, WORKSPACE.id, ROOM_B.id);
  const room = Promise.withResolvers<Reply | Error>();
  const { api, live } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": ROOMS,
    [`/api/rooms/${ROOM_B.id}`]: room.promise,
    [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
  });
  await waitFor(() => expect(api.requests).toContain(`GET /api/rooms/${ROOM_B.id}`));
  await act(async () => room.resolve(reply));

  await waitFor(() => expect(screen.queryByRole("heading", { name: "Choose a Room" })).not.toBeNull());
  expect(window.location.pathname).toBe("/");
  expect(screen.getByRole("heading", { name: "Work", level: 1 })).toBeVisible();
  expect(within(sidebar()).getByRole("link", { name: "Design team" })).not.toHaveAttribute("aria-current");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(live.opened).toHaveLength(0);
});

// fails if: returning home skips the remembered Room, or reuses its old membership instead of reading it again.
it.each(["browser history", "Work button"])(
  "returning home through %s rechecks the remembered Room",
  async (navigation) => {
    const { api, live } = renderApp(
      {
        "/api/me": SIGNED_IN,
        "/api/rooms": ROOMS,
        [`/api/rooms/${ROOM_A.id}`]: [roomDetail(ROOM_A), { status: 200, body: { ...ROOM_A, members: [] } }],
        [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
        "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
        "/api/agents/models": { status: 200, body: { models: [] } },
      },
      `/rooms/${ROOM_A.id}`,
    );
    await screen.findByRole("textbox", { name: "Message" });
    await waitFor(() => expect(live.opened).toHaveLength(1));
    if (navigation === "browser history") {
      act(() => {
        window.history.pushState(null, "", "/");
        window.dispatchEvent(new PopStateEvent("popstate"));
      });
    } else {
      await openSidebarArea("Library");
      await screen.findByRole("heading", { name: "Agents", level: 1 });
      await openSidebarArea("Work");
    }

    await waitFor(() =>
      expect(api.requests.filter((request) => request === `GET /api/rooms/${ROOM_A.id}`)).toHaveLength(2),
    );
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Choose a Room" })).not.toBeNull());
    expect(window.location.pathname).toBe("/");
    expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
    expect(live.opened).toHaveLength(1);
  },
);

// fails if: a stale sidebar membership makes an Owner reopen a Room they can only read, or a 404 reveals it.
it.each([
  [
    "an Owner who is not a member",
    {
      ...roomDetail(ROOM_B),
      body: {
        ...ROOM_B,
        members: [{ userId: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Grace Hopper", role: "admin" }],
      },
    },
  ],
  ["a Room that returns 404", NOT_FOUND],
  [
    "a suspended member",
    {
      ...roomDetail(ROOM_B),
      body: { ...ROOM_B, members: [{ userId: USER.id, name: USER.name, role: "member", status: "suspended" }] },
    },
  ],
])("the remembered Room leaves Work at home for %s", async (_case, reply) => {
  rememberLastRoom(USER.id, WORKSPACE.id, ROOM_B.id);
  const room = Promise.withResolvers<Reply>();
  const { api, live } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": ROOMS,
    [`/api/rooms/${ROOM_B.id}`]: room.promise,
    [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
  });
  await waitFor(() => expect(api.requests).toContain("GET /api/rooms"));
  const link = await within(sidebar()).findByRole("link", { name: "Design team" });
  expect(link).not.toHaveAttribute("aria-current");
  await act(async () => room.resolve(reply));

  await waitFor(() => expect(screen.queryByRole("heading", { name: "Choose a Room" })).not.toBeNull());
  expect(window.location.pathname).toBe("/");
  expect(screen.queryByRole("heading", { level: 1, name: "Design team" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Room not found" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(link).not.toHaveAttribute("aria-current");
  expect(live.opened).toHaveLength(0);
});

// fails if: a remembered Room crosses the workspace boundary before or after the new workspace's list answers.
it("never requests a Room remembered in another workspace", async () => {
  rememberLastRoom(USER.id, WORKSPACE.id, ROOM_B.id);
  const other = { ...WORKSPACE, id: "workspace_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7" };
  const { api } = renderApp({
    "/api/me": { status: 200, body: { user: USER, workspace: { ...other, role: "owner" } } },
    "/api/rooms": NO_ROOMS,
  });
  await screen.findByRole("heading", { name: "No Rooms yet" });
  // #647: "No Rooms yet" reads the agents, for Create your first agent, from an effect that runs after the heading
  // shows: on a loaded machine the list was compared before that reading, and the test failed without a cause.
  await waitFor(() => expect(api.requests).toContain("GET /api/agents"));
  // ADR-0086: Work also reads the person's conversations, in either order with the Rooms.
  expect([...api.requests].sort()).toEqual([
    "GET /api/agents",
    "GET /api/conversations",
    "GET /api/me",
    "GET /api/rooms",
  ]);
});

// fails if: a list that already knows the remembered Room is suspended leaves home waiting for its cancelled read.
it("stays home when the list reports a suspension before the remembered Room answers", async () => {
  rememberLastRoom(USER.id, WORKSPACE.id, ROOM_B.id);
  renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": { status: 200, body: { rooms: [{ id: ROOM_B.id, name: ROOM_B.name, access: "suspended" }] } },
    [`/api/rooms/${ROOM_B.id}`]: Promise.withResolvers<Reply>().promise,
    [`/api/rooms/${ROOM_B.id}/events`]: Promise.withResolvers<Reply>().promise,
  });
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Choose a Room" })).not.toBeNull());
  expect(screen.queryByRole("heading", { name: "No access" })).toBeNull();
  expect(window.location.pathname).toBe("/");
});

// fails if: navigating away leaves a prefetched page alive, or a late 401 from it ends the newer Room's session.
it("cancels the old Room and events together and ignores their late answers", async () => {
  const room = Promise.withResolvers<Reply>();
  const events = Promise.withResolvers<Reply>();
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: room.promise,
      [`/api/rooms/${ROOM_A.id}/events`]: events.promise,
      [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
      [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
    },
    `/rooms/${ROOM_A.id}`,
  );
  await waitFor(() => expect(api.requests).toContain(`GET /api/rooms/${ROOM_A.id}/events`));
  const roomIndex = api.requests.indexOf(`GET /api/rooms/${ROOM_A.id}`);
  const historyIndex = api.requests.indexOf(`GET /api/rooms/${ROOM_A.id}/events`);
  fireEvent.click(await within(sidebar()).findByRole("link", { name: "Design team" }));
  await screen.findByRole("textbox", { name: "Message" });
  expect(api.signals[roomIndex]?.aborted).toBe(true);
  expect(api.signals[historyIndex]?.aborted).toBe(true);
  const expired = {
    status: 401,
    body: { type: "about:blank", title: "Unauthorized", status: 401, code: "unauthenticated" },
  };
  await act(async () => {
    room.resolve(expired);
    events.resolve(expired);
  });
  expect(screen.getByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
  expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
});

// fails if: reopening waits for the sidebar list to confirm membership, or never selects the opened Room.
it("a remembered Room opens for a member while the list of Rooms is still pending", async () => {
  rememberLastRoom(USER.id, WORKSPACE.id, ROOM_B.id);
  const list = Promise.withResolvers<Reply>();
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": list.promise,
    [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
    [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
  });

  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Message" })).not.toBeNull());
  expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
  expect(screen.getByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
  expect(window.location.pathname).toBe(`/rooms/${ROOM_B.id}`);
  expect(api.requests.filter((request) => request === `GET /api/rooms/${ROOM_B.id}`)).toHaveLength(1);
  await act(async () => list.resolve(ROOMS));
  expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
  expect(within(sidebar()).getByRole("link", { name: "Design team" })).toHaveAttribute("aria-current", "page");
});

// fails if: retrying a failed prefetched history reuses that failed promise instead of fetching a fresh page.
it("Try again reads a fresh history after the prefetched page fails", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
      [`/api/rooms/${ROOM_B.id}/events`]: [{ status: 503, body: {} }, NO_EVENTS],
    },
    `/rooms/${ROOM_B.id}`,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Try again" })).toBeNull());
  expect(api.requests.filter((request) => request === `GET /api/rooms/${ROOM_B.id}/events`)).toHaveLength(2);
  expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
});
