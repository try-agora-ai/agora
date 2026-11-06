import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { openSidebarArea, sidebarAreaItem } from "@/testing/sidebar-area.ts";
import { NO_EVENTS, ROOM_A, ROOMS, renderApp, roomDetail, SIGNED_IN, sidebar } from "../testing/render-app.tsx";

// #475 (WCAG 2.4.2): each page names the tab, "<page> · Agora", and a move to another page takes the focus to its
// title, or to the first field of an editor; in a Room, to the composer (#108).

afterEach(() => {
  vi.useRealTimers();
});

const ROUTES = {
  "/api/me": SIGNED_IN,
  "/api/rooms": ROOMS,
  [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
  [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
  "/api/agents": { status: 200, body: { agents: [], canCreate: true } },
  "/api/members": { status: 200, body: { members: [], invites: [] } },
  "/api/rooms/all": { status: 200, body: { rooms: [] } },
};

// fails if: the tab of a Room does not say which Room, or keeps its old name once it is renamed, or keeps it once the
// person no longer reads the Room
it("a Room names the tab, follows its new name, and leaves it once the person is out of the Room", async () => {
  // A member: an Owner taken out of a Room goes back to reading it (#21).
  const { live } = renderApp(
    {
      ...ROUTES,
      "/api/me": {
        status: 200,
        body: { ...SIGNED_IN.body, workspace: { ...SIGNED_IN.body.workspace, role: "member" } },
      },
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("heading", { level: 1, name: "Product launch" });
  await waitFor(() => expect(document.title).toBe("Product launch · Agora"));
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));

  act(() =>
    source.emit(
      "room.event",
      {
        roomId: ROOM_A.id,
        event: {
          seq: 1,
          eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
          type: "room.renamed",
          author: { type: "user", id: SIGNED_IN.body.user.id },
          payload: { name: "Launch v2" },
          createdAt: "2026-10-02T10:00:00.000Z",
        },
      },
      "1",
    ),
  );
  await waitFor(() => expect(document.title).toBe("Launch v2 · Agora"));
  act(() => source.emit("room.ended", { roomId: ROOM_A.id, reason: "not_a_member" }));

  await screen.findByRole("heading", { level: 2, name: "Room not found" });
  await waitFor(() => expect(document.title).toBe("Work · Agora"));
});

// fails if: going to Library or Manage by the sidebar leaves the tab named after the page before, or the focus on the
// sidebar's button instead of the page's title
it("Library and Manage's pages name the tab, and going there puts the focus on their title", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-16T12:00:00.000Z") });
  renderApp(
    {
      ...ROUTES,
      [`/api/runs?${new URLSearchParams({ from: "2026-10-09T12:00:00.000Z" })}`]: {
        status: 200,
        body: { runs: [], next: null, total: { count: 0, costMicroUsd: 0 } },
      },
    },
    `/rooms/${ROOM_A.id}`,
  );
  await screen.findByRole("textbox", { name: "Message" });

  for (const [area, title] of [
    ["Library", "Agents"],
    ["Manage", "People"],
  ] as const) {
    await openSidebarArea(area);
    const heading = await screen.findByRole("heading", { level: 1, name: title });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(document.title).toBe(`${title} · Agora`);
    // Focusable from a script only: Tab does not stop on a title.
    expect(heading).toHaveAttribute("tabindex", "-1");
  }
  for (const [link, title] of [
    ["All Rooms", "All rooms"],
    ["Runs", "Runs"],
  ] as const) {
    fireEvent.click(within(sidebar()).getByRole("link", { name: link }));
    const heading = await screen.findByRole("heading", { level: 1, name: title });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(document.title).toBe(`${title} · Agora`);
  }

  await openSidebarArea("Work");
  expect(await screen.findByRole("textbox", { name: "Message" })).toHaveFocus();
  await waitFor(() => expect(document.title).toBe("What are we working on, Ada? · Agora"));
});

// fails if: an editor opened from a page leaves the focus on the button that opened it, not on its first field
it("New collection names the tab and puts the focus on its first field once it shows", async () => {
  renderApp(
    {
      ...ROUTES,
      "/api/collections": { status: 200, body: { collections: [], canCreate: true } },
      "/api/library/data-sources": { status: 200, body: { dataSources: [] } },
    },
    "/library/collections",
  );
  await waitFor(() => expect(document.title).toBe("Collections · Agora"));

  fireEvent.click(await screen.findByRole("button", { name: "Create Collection" }));

  const name = await screen.findByRole("textbox", { name: "Name" });
  await waitFor(() => expect(name).toHaveFocus());
  expect(name).not.toHaveAttribute("tabindex");
  expect(document.title).toBe("New collection · Agora");
});

// fails if: opening the app at a page takes the focus there, which only a move to it should (#475)
it("opening the app at a page names the tab without moving the focus", async () => {
  renderApp(ROUTES, "/library/agents");

  await screen.findByRole("heading", { level: 1, name: "Agents" });
  await waitFor(() => expect(document.title).toBe("Agents · Agora"));
  expect(document.activeElement).toBe(document.body);
});

// fails if: a page whose chunk is still on its way renames the tab to nothing, or never takes the focus once it shows
it("a page that shows after its chunk keeps the tab's name meanwhile, then names it and takes the focus", async () => {
  // A module graph of its own, so Library's chunk is not in yet: the setup loads it for the other tests.
  vi.resetModules();
  const [{ default: App }, { createApiClient }, { fakeApiFetch }, { fakeRealtime }] = await Promise.all([
    import("../App.tsx"),
    import("../lib/api.ts"),
    import("../testing/fake-api.ts"),
    import("../testing/fake-event-source.ts"),
  ]);
  render(
    <App
      client={createApiClient({ fetch: fakeApiFetch(ROUTES).fetch })}
      realtime={fakeRealtime().realtime}
      location={{ pathname: `/rooms/${ROOM_A.id}`, search: "" }}
      navigate={() => undefined}
    />,
  );
  await screen.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(document.title).toBe("Product launch · Agora"));

  const item = await sidebarAreaItem("Library");
  fireEvent.click(item);
  expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  expect(document.title).toBe("Product launch · Agora");

  const heading = await screen.findByRole("heading", { level: 1, name: "Agents" });
  await waitFor(() => expect(heading).toHaveFocus());
  expect(document.title).toBe("Agents · Agora");
});
