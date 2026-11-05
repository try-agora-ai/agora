import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { openSidebarArea } from "@/testing/sidebar-area.ts";
import App from "../App.tsx";
import { createApiClient } from "../lib/api.ts";
import { fakeApiFetch } from "../testing/fake-api.ts";
import { fakeRealtime } from "../testing/fake-event-source.ts";
import { NO_EVENTS, ROOM_A, ROOM_B, renderApp, SIGNED_IN, sidebar, USER } from "../testing/render-app.tsx";

// #441: an archived Room leaves the person's Rooms for the "Archived" filter of the sidebar as soon as they hear of it,
// and an Owner archives any Room from Manage → All rooms.

const BEA_ID = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const MY_ROOMS = { status: 200, body: { rooms: [ROOM_A, ROOM_B] } };
const LIST = (...rooms: Array<typeof ROOM_A>) => ({ status: 200, body: { rooms } });
const ARCHIVED_LIST = "/api/rooms?archived=true";
const FAILED = { status: 503, body: { type: "about:blank", title: "Unavailable", status: 503, code: "unavailable" } };
const AS_MEMBER = {
  status: 200,
  body: {
    ...ROOM_B,
    members: [
      { userId: USER.id, name: USER.name, role: "member" },
      { userId: BEA_ID, name: "Bea Souza", role: "admin" },
    ],
  },
};
const change = (seq: number, type: "room.archived" | "room.restored") => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type,
  author: { type: "user", id: BEA_ID },
  payload: {},
  createdAt: "2026-10-02T10:00:00.000Z",
});
/** The names the sidebar lists, of the two Rooms of these tests. */
const listed = () =>
  within(sidebar())
    .queryAllByRole("link")
    .map((link) => link.textContent)
    .filter((name) => name === ROOM_A.name || name === ROOM_B.name);
const toggle = () => fireEvent.click(within(sidebar()).getByRole("button", { name: "Archived Rooms" }));

/** Opens Design team as a member, archived or not, with its stream ready. */
async function openDesignTeam(routes: Parameters<typeof renderApp>[0], archived = false) {
  const opened = { status: 200, body: { ...AS_MEMBER.body, archived } };
  const app = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": MY_ROOMS,
      [`/api/rooms/${ROOM_B.id}`]: [opened, { status: 200, body: { ...AS_MEMBER.body, archived: !archived } }],
      [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
      ...routes,
    },
    `/rooms/${ROOM_B.id}`,
  );
  await screen.findByRole("heading", { level: 1, name: ROOM_B.name });
  await waitFor(() => expect(app.live.opened.length).toBeGreaterThan(0));
  const source = app.live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  const arrives = (event: ReturnType<typeof change>) =>
    act(() => source.emit("room.event", { roomId: ROOM_B.id, event }, String(event.seq)));
  return { ...app, arrives };
}

// fails if: the sidebar does not offer the archived Rooms, shows them mixed with the others, or does not go back
it("the filter Archived shows the person's archived Rooms in place of the others, and back", async () => {
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": MY_ROOMS, [ARCHIVED_LIST]: LIST(ROOM_B) });
  await screen.findByRole("navigation", { name: "Sidebar" });
  await waitFor(() => expect(listed()).toEqual([ROOM_A.name, ROOM_B.name]));

  toggle();
  await waitFor(() => expect(listed()).toEqual([ROOM_B.name]));
  toggle();

  await waitFor(() => expect(listed()).toEqual([ROOM_A.name, ROOM_B.name]));
});

// fails if: a failed reading of the archived Rooms is not told, cannot be tried again, or its error outlives a reading
// that worked
it("a failed reading of the archived Rooms says so, and trying again lists them", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms": MY_ROOMS, [ARCHIVED_LIST]: [FAILED, held.promise] });
  await screen.findByRole("navigation", { name: "Sidebar" });

  toggle();
  const retry = await within(sidebar()).findByRole("button", { name: "Try again" });
  fireEvent.click(retry);
  await waitFor(() => expect(retry).toBeDisabled());
  held.resolve(LIST(ROOM_B));

  await waitFor(() => expect(listed()).toEqual([ROOM_B.name]));
  expect(within(sidebar()).queryByRole("button", { name: "Try again" })).toBeNull();
});

// fails if: an ended session met reading the archived Rooms does not sign the person out
it("an ended session met reading the archived Rooms signs the person out", async () => {
  renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": MY_ROOMS,
    [ARCHIVED_LIST]: {
      status: 401,
      body: { type: "about:blank", title: "Sign in to continue", status: 401, code: "unauthorized" },
    },
  });
  await screen.findByRole("navigation", { name: "Sidebar" });

  toggle();

  expect(await screen.findByRole("heading", { name: "Welcome to Agora" })).toBeVisible();
});

// fails if: an archive heard live leaves the Room among the person's Rooms, or the Archived list shown does not get it
it("an archive heard with the Room open moves it from the Rooms to the Archived list shown, at once", async () => {
  const { arrives } = await openDesignTeam({ [ARCHIVED_LIST]: [LIST(), LIST(ROOM_B)] });
  toggle();
  expect(await within(sidebar()).findByText("No archived Rooms")).toBeVisible();

  arrives(change(1, "room.archived"));

  expect(await screen.findByRole("region", { name: "Archived" })).toBeVisible();
  await waitFor(() => expect(listed()).toEqual([ROOM_B.name]));
  toggle();
  await waitFor(() => expect(listed()).toEqual([ROOM_A.name]));
});

// fails if: a restore heard live does not bring the Room back to the person's Rooms
it("a restore heard with the archived Room open brings it back to the Rooms, at once", async () => {
  const { arrives } = await openDesignTeam(
    { "/api/rooms": LIST(ROOM_A), [ARCHIVED_LIST]: [LIST(ROOM_B), LIST()] },
    true,
  );
  await waitFor(() => expect(listed()).toEqual([ROOM_A.name]));

  arrives(change(1, "room.restored"));

  expect(await screen.findByRole("textbox", { name: "Message" })).toBeVisible();
  await waitFor(() => expect(listed()).toEqual([ROOM_B.name, ROOM_A.name]));
});

// fails if: a person removed from the Room while it is open keeps it among their Rooms
it("a person removed from the open Room loses it from their Rooms", async () => {
  const { live } = await openDesignTeam({});
  const source = live.latest();

  act(() =>
    source.emit(
      "room.event",
      {
        roomId: ROOM_B.id,
        event: {
          ...change(1, "room.archived"),
          type: "member.removed",
          payload: { userId: USER.id, name: USER.name },
        },
      },
      "1",
    ),
  );

  await waitFor(() => expect(listed()).toEqual([ROOM_A.name]));
});

const ALL_ROOMS = {
  status: 200,
  body: { rooms: [{ ...ROOM_B, admins: [{ userId: BEA_ID, name: "Bea Souza" }], memberCount: 2, isMember: true }] },
};

// fails if: a Room the Owner archives from All rooms stays among their Rooms
it("a Room the Owner is in, archived from All rooms, leaves their Rooms", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": MY_ROOMS,
      "/api/rooms/all": ALL_ROOMS,
      [ARCHIVED_LIST]: LIST(ROOM_B),
      [`POST /api/rooms/${ROOM_B.id}/archive`]: { status: 201, body: change(1, "room.archived") },
    },
    "/manage/rooms",
  );
  fireEvent.keyDown(await screen.findByRole("button", { name: `Actions for ${ROOM_B.name}` }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
  fireEvent.click(
    within(await screen.findByRole("alertdialog", { name: "Archive Design team?" })).getByRole("button", {
      name: "Archive",
    }),
  );
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

  await openSidebarArea("Work");

  await waitFor(() => expect(listed()).toEqual([ROOM_A.name]));
});

// fails if: the archived Rooms are read through the client Work had first, after the app was given another
it("the archived Rooms are read through the client the app has now", async () => {
  const live = fakeRealtime();
  const view = (fetch: ReturnType<typeof fakeApiFetch>) => (
    <App
      client={createApiClient({ fetch: fetch.fetch })}
      realtime={live.realtime}
      location={{ pathname: "/", search: "", hash: "" }}
      navigate={() => undefined}
    />
  );
  const first = fakeApiFetch({ "/api/me": SIGNED_IN, "/api/rooms": MY_ROOMS, [ARCHIVED_LIST]: LIST(ROOM_B) });
  const second = fakeApiFetch({ "/api/me": SIGNED_IN, "/api/rooms": MY_ROOMS, [ARCHIVED_LIST]: LIST(ROOM_A) });
  const page = render(view(first));
  await screen.findByRole("navigation", { name: "Sidebar" });

  page.rerender(view(second));
  toggle();

  await waitFor(() => expect(listed()).toEqual([ROOM_A.name]));
  expect(first.requests).not.toContain(`GET ${ARCHIVED_LIST}`);
});
