import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it } from "vitest";
import {
  NO_EVENTS,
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

// fails if: returning home reopens the Room (founder's decision of 2026-11-05) or leaves it on screen.
it.each(["browser history", "Work button"])(
  "returning home through %s shows the home of the chat, without reading the Room again",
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

    await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" });
    expect(api.requests.filter((request) => request === `GET /api/rooms/${ROOM_A.id}`)).toHaveLength(1);
    expect(window.location.pathname).toBe("/");
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveAttribute("placeholder", "Ask Metis…");
    expect(live.opened).toHaveLength(1);
  },
);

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

// fails if (founder's decision of 2026-11-05, ADR-0086): opening Work reads or reopens a Room, even one the browser still
// remembers from before the decision, instead of the home of the personal chat
it("opening Work leads to the home of the personal chat, and never to a Room", async () => {
  localStorage.setItem(`agora:last-room:${WORKSPACE.id}:${USER.id}`, ROOM_B.id);
  const { api, live } = renderApp({ "/api/me": SIGNED_IN, "/api/rooms": ROOMS });

  expect(await screen.findByRole("heading", { level: 1, name: "What are we working on, Ada?" })).toBeVisible();
  expect(window.location.pathname).toBe("/");
  const navigation = await screen.findByRole("navigation", { name: "Sidebar" });
  expect(within(navigation).getByRole("link", { name: "New conversation" })).toHaveAttribute("aria-current", "page");
  await within(navigation).findByRole("link", { name: "Design team" });
  expect(api.requests.filter((request) => request.startsWith("GET /api/rooms/"))).toEqual([]);
  expect(live.opened).toHaveLength(0);
});

// fails if: a Room stops opening by its link or by a click, or the click from the home does not show the Room
it("a Room still opens by its link and by a click from the home", async () => {
  const routes = {
    "/api/me": SIGNED_IN,
    "/api/rooms": ROOMS,
    [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
    [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
  };
  renderApp(routes);
  fireEvent.click(
    await within(await screen.findByRole("navigation", { name: "Sidebar" })).findByRole("link", {
      name: "Design team",
    }),
  );
  expect(await screen.findByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
  expect(window.location.pathname).toBe(`/rooms/${ROOM_B.id}`);
  cleanup();

  window.history.replaceState(null, "", `/rooms/${ROOM_B.id}`);
  renderApp(routes, `/rooms/${ROOM_B.id}`);
  expect(await screen.findByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
  expect(window.location.pathname).toBe(`/rooms/${ROOM_B.id}`);
});
