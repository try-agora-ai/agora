import { act, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { rememberLastRoom } from "@/lib/last-room.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { renderApp } from "@/testing/render-app.tsx";
import { openSidebarArea } from "@/testing/sidebar-area.ts";
import { NO_EVENTS, ROOM_A, ROOM_B, ROOMS, roomDetail, SIGNED_IN, USER, WORKSPACE } from "@/testing/web-fixtures.ts";
import App from "./App.tsx";

// fails if: enabling the personal chat duplicates a shared Room's startup reads instead of reusing its opening
it("the staged personal chat reuses a shared Room's cold opening", async () => {
  vi.stubEnv("VITE_PERSONAL_CHAT", "true");
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      "/api/conversations": { status: 200, body: { conversations: [] } },
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await screen.findByRole("textbox", { name: "Message" })).toBeEnabled();
  expect(api.requests.filter((request) => request === `GET /api/rooms/${ROOM_A.id}`)).toHaveLength(1);
  expect(api.requests.filter((request) => request === `GET /api/rooms/${ROOM_A.id}/events`)).toHaveLength(1);
});

// fails if: the initial Room and its events wait for Work to mount, after its chunk finishes downloading.
it("starts the initial Room and events before rendering Work", async () => {
  const api = fakeApiFetch({
    "/api/me": SIGNED_IN,
    "/api/rooms": ROOMS,
    [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
    [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
  });
  const startedBeforeWork: boolean[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    if (String(input).endsWith(`/rooms/${ROOM_A.id}`) || String(input).endsWith(`/rooms/${ROOM_A.id}/events`))
      startedBeforeWork.push(document.querySelector("main") === null);
    return api.fetch(input, init);
  };
  const live = fakeRealtime();
  render(
    <App
      client={createApiClient({ fetch })}
      realtime={live.realtime}
      location={{ pathname: `/rooms/${ROOM_A.id}`, search: "" }}
    />,
  );
  await screen.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(api.requests).toContain(`GET /api/rooms/${ROOM_A.id}/events`));
  expect(startedBeforeWork).toEqual([true, true]);
  expect(api.requests.filter((request) => request === `GET /api/rooms/${ROOM_A.id}/events`)).toHaveLength(1);
});

// fails if: opening Manage speculatively reads the Room remembered for Work.
it("opening Manage never requests the remembered Room", async () => {
  rememberLastRoom(USER.id, WORKSPACE.id, ROOM_A.id);
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/members": { status: 200, body: { members: [], invites: [] } },
    },
    "/manage/people",
  );
  await screen.findByRole("heading", { name: "People", level: 1 });
  // #474: Manage is in Work's shell, which reads the list of Rooms; never the Room remembered.
  expect(api.requests).toContain("GET /api/members");
  expect(api.requests.filter((request) => request.startsWith(`GET /api/rooms/${ROOM_A.id}`))).toEqual([]);
});

// fails if: coming back to Work does not start the Room remembered with the session, before Work reads its list
// (#470), or a page of Library starts it though it opens no Room (#474)
it.each([
  ["/", true],
  ["/library/agents", false],
])("opening %s starts the remembered Room with the session: %s", async (path, starts) => {
  rememberLastRoom(USER.id, WORKSPACE.id, ROOM_A.id);
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
    },
    path,
  );
  await waitFor(() => expect(api.requests).toContain("GET /api/rooms"));

  const room = api.requests.indexOf(`GET /api/rooms/${ROOM_A.id}`);
  if (starts) expect(room).toBeLessThan(api.requests.indexOf("GET /api/rooms"));
  else expect(room).toBe(-1);
});

// fails if: leaving Work only cancels reads started there, leaving the startup history alive under Manage.
it("leaving Work cancels the initial history even while it is pending", async () => {
  const held = Promise.withResolvers<never>();
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      "/api/members": { status: 200, body: { members: [], invites: [] } },
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: held.promise,
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("textbox", { name: "Message" });
  await openSidebarArea("Manage");
  await screen.findByRole("heading", { name: "People", level: 1 });
  const index = api.requests.indexOf(`GET /api/rooms/${ROOM_A.id}/events`);
  expect(api.signals[index]?.aborted).toBe(true);
});

// fails if: returning from Manage reuses the initial opening's cancelled snapshot instead of checking access again.
it("returning to Work reads the initial Room again", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": ROOMS,
      "/api/members": { status: 200, body: { members: [], invites: [] } },
      [`/api/rooms/${ROOM_A.id}`]: [
        roomDetail(ROOM_A),
        { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } },
      ],
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("textbox", { name: "Message" });
  await openSidebarArea("Manage");
  await screen.findByRole("heading", { name: "People", level: 1 });
  await openSidebarArea("Work");
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Choose a Room" })).not.toBeNull());
  expect(api.requests.filter((request) => request === `GET /api/rooms/${ROOM_A.id}`)).toHaveLength(2);
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
});

// fails if: changing the address during startup consumes another Room's snapshot or leaves its reads alive.
it("discards the initial opening when the address changes before Work mounts", async () => {
  const session = Promise.withResolvers<{ status: number; body: unknown }>();
  const held = Promise.withResolvers<never>();
  const { api } = renderApp(
    {
      "/api/me": session.promise,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: held.promise,
      [`/api/rooms/${ROOM_A.id}/events`]: held.promise,
      [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
      [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
    },
    `/rooms/${ROOM_A.id}`,
  );
  await act(async () => {
    window.history.pushState(null, "", `/rooms/${ROOM_B.id}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await act(async () => session.resolve(SIGNED_IN));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Design team", level: 1 })).not.toBeNull());
  const roomIndex = api.requests.indexOf(`GET /api/rooms/${ROOM_A.id}`);
  const eventsIndex = api.requests.indexOf(`GET /api/rooms/${ROOM_A.id}/events`);
  expect(api.signals[roomIndex]?.aborted).toBe(true);
  expect(api.signals[eventsIndex]?.aborted).toBe(true);
  expect(screen.queryByRole("heading", { name: "Product launch", level: 1 })).toBeNull();
});

// fails if: a Room opened by its link waits for /me before its Room and events are asked for (#470, App.tsx).
it("a Room opened by its link asks for the Room and its events before /me answers", async () => {
  const me = Promise.withResolvers<{ status: number; body: unknown }>();
  const { api } = renderApp(
    {
      "/api/me": me.promise,
      "/api/rooms": ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
    },
    `/rooms/${ROOM_A.id}`,
  );

  await waitFor(() =>
    expect(api.requests).toEqual([`GET /api/rooms/${ROOM_A.id}`, `GET /api/rooms/${ROOM_A.id}/events`, "GET /api/me"]),
  );
  await act(async () => me.resolve(SIGNED_IN));

  expect(await screen.findByRole("textbox", { name: "Message" })).toBeVisible();
  expect(api.requests.filter((request) => request === `GET /api/rooms/${ROOM_A.id}/events`)).toHaveLength(1);
});

// fails if: the Room asked for before /me is shown, or breaks the sign-in page, for someone without a session
it("a Room link opened without a session shows the sign-in page and drops the Room it asked for", async () => {
  const unauthenticated = {
    status: 401,
    body: { type: "about:blank", title: "Unauthenticated", status: 401, code: "unauthorized" },
  };
  const { api } = renderApp(
    {
      "/api/me": unauthenticated,
      [`/api/rooms/${ROOM_A.id}`]: unauthenticated,
      [`/api/rooms/${ROOM_A.id}/events`]: unauthenticated,
    },
    `/rooms/${ROOM_A.id}`,
  );

  expect(await screen.findByRole("textbox", { name: "Email" })).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(api.requests.filter((request) => request.startsWith("GET /api/rooms"))).toEqual([
    `GET /api/rooms/${ROOM_A.id}`,
    `GET /api/rooms/${ROOM_A.id}/events`,
  ]);
});

// fails if (#901): with the personal chat on, the session's opening still reads the Room the browser remembers
it("with the personal chat on, opening / starts no remembered Room", async () => {
  vi.stubEnv("VITE_PERSONAL_CHAT", "true");
  rememberLastRoom(USER.id, WORKSPACE.id, ROOM_A.id);
  const { api } = renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": ROOMS,
    "/api/conversations": { status: 200, body: { conversations: [] } },
  });
  await waitFor(() => expect(api.requests).toContain("GET /api/rooms"));
  expect(api.requests.filter((request) => request.startsWith(`GET /api/rooms/${ROOM_A.id}`))).toEqual([]);
});
