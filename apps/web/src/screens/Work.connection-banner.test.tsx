import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { fakeRealtime } from "../testing/fake-event-source.ts";
import { NO_EVENTS, ROOM_A, ROOM_B, ROOMS, renderApp, roomDetail, SIGNED_IN } from "../testing/render-app.tsx";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const GONE_ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c9";
const NOT_FOUND = { status: 404, body: { type: "about:blank", title: "Not found", status: 404, code: "not_found" } };
const IN_ROOM_A = {
  "/api/me": SIGNED_IN,
  "/api/rooms": ROOMS,
  [`/api/rooms/${ROOM_A.id}`]: roomDetail(ROOM_A),
  [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
  [`/api/rooms/${GONE_ROOM_ID}`]: NOT_FOUND,
  [`/api/rooms/${ROOM_B.id}`]: roomDetail(ROOM_B),
  [`/api/rooms/${ROOM_B.id}/events`]: NO_EVENTS,
};

const banner = () => screen.queryByRole("status", { name: "Connection" });

/** Room A open, its connection ready. */
async function openRoomA() {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { live } = renderApp(IN_ROOM_A, `/rooms/${ROOM_A.id}`);
  await waitFor(() => expect(live.opened.length).toBe(1));
  act(() => live.latest().emit("ready", { rooms: [] }));
  return live;
}

const ready = (live: ReturnType<typeof fakeRealtime>) => act(() => live.latest().emit("ready", { rooms: [] }));

// fails if: the band shows while connected, blinks at once on a drop, does not grow into Still reconnecting, or stays
// after the connection is back
it("the band shows Reconnecting 5 s after the connection drops, Still reconnecting at 20 s, and goes when it is back", async () => {
  const live = await openRoomA();
  expect(banner()).toBeNull();

  act(() => live.latest().drop());
  await act(() => vi.advanceTimersByTimeAsync(4_900));
  expect(banner()).toBeNull();

  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(banner()).toHaveTextContent("Reconnecting… Messages you send will go out when the connection is back.");
  expect(screen.queryByRole("button", { name: "Try now" })).toBeNull();

  await act(() => vi.advanceTimersByTimeAsync(15_000));
  expect(banner()).toHaveTextContent(
    "Still reconnecting… New messages may be delayed. Yours are saved and will be sent.",
  );
  expect(screen.getByRole("button", { name: "Try now" })).toBeVisible();

  ready(live);
  expect(banner()).toBeNull();
  expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
});

/** The browser says it lost or got back the network. */
function browserGoes(state: "offline" | "online") {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(state === "online");
  act(() => {
    window.dispatchEvent(new Event(state));
  });
}

// fails if: Try now is not offered, opens nothing, does not say it is trying, or hides a failed attempt
it("Try now opens a connection at once, shows Reconnecting while it tries, and Still reconnecting again if it fails", async () => {
  const live = await openRoomA();
  act(() => live.latest().drop());
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  const before = live.opened.length;

  act(() => screen.getByRole("button", { name: "Try now" }).click());

  expect(live.opened.length).toBe(before + 1);
  expect(banner()).toHaveTextContent("Reconnecting…");
  act(() => live.latest().drop());
  expect(banner()).toHaveTextContent("Still reconnecting…");

  act(() => screen.getByRole("button", { name: "Try now" }).click());
  ready(live);
  expect(banner()).toBeNull();
});

// fails if: the first connection that takes long says nothing, or says Reconnecting though it never connected
it("a first connection still not ready after 5 s shows Connecting…", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "Date"] });
  const { live } = renderApp(IN_ROOM_A, `/rooms/${ROOM_A.id}`);
  await waitFor(() => expect(live.opened.length).toBe(1));

  await act(() => vi.advanceTimersByTimeAsync(5_000));

  expect(banner()).toHaveTextContent("Connecting… Messages you send will go out once Agora is connected.");
  ready(live);
  expect(banner()).toBeNull();
});

// fails if: the browser going offline waits like a drop, or going online does not reconnect at once
it("the browser going offline shows Offline at once; back online, it reconnects now and shows Reconnecting until open", async () => {
  const live = await openRoomA();
  const before = live.opened.length;

  browserGoes("offline");
  expect(banner()).toHaveTextContent(
    "You're offline. Check your internet connection. Messages will be sent when you're back online.",
  );
  act(() => live.latest().drop());
  expect(banner()).toHaveTextContent("You're offline.");

  browserGoes("online");
  expect(live.opened.length).toBe(before + 1);
  expect(banner()).toHaveTextContent("Reconnecting…");
  ready(live);
  expect(banner()).toBeNull();
});

// fails if: outside a Room the band is missing when offline, or stays with the state of a connection that closed
it("outside a Room, only Offline shows, and leaving a Room while reconnecting takes the band away", async () => {
  const live = await openRoomA();
  act(() => live.latest().drop());
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(banner()).toHaveTextContent("Still reconnecting…");

  // The browser goes back to the address of a Room the person cannot see: Work, with no Room open.
  act(() => window.history.pushState(null, "", `/rooms/${GONE_ROOM_ID}`));
  act(() => window.dispatchEvent(new PopStateEvent("popstate")));
  expect(await screen.findByRole("heading", { level: 2, name: "Room not found" })).toBeVisible();
  await waitFor(() => expect(banner()).toBeNull());
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(banner()).toBeNull();

  browserGoes("offline");
  expect(banner()).toHaveTextContent("You're offline.");
  browserGoes("online");
  expect(banner()).toBeNull();
});

// fails if: an attempt from Try now that never gets ready nor fails keeps saying Reconnecting and hides Try now
it("a Try now attempt that hangs goes back to Still reconnecting with Try now after 10 s", async () => {
  const live = await openRoomA();
  act(() => live.latest().drop());
  await act(() => vi.advanceTimersByTimeAsync(20_000));

  act(() => screen.getByRole("button", { name: "Try now" }).click());
  await act(() => vi.advanceTimersByTimeAsync(9_900));
  expect(banner()).toHaveTextContent("Reconnecting…");

  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(banner()).toHaveTextContent("Still reconnecting…");
  const before = live.opened.length;
  act(() => screen.getByRole("button", { name: "Try now" }).click());
  expect(live.opened.length).toBe(before + 1);
  ready(live);
  expect(banner()).toBeNull();
});

// fails if: back online with the old connection still taken as open, nothing reopens and the band goes before the
// server confirms
it("back online with no error from the connection, it reopens at once and shows Reconnecting until ready", async () => {
  const live = await openRoomA();
  const before = live.opened.length;

  browserGoes("offline");
  browserGoes("online");

  expect(live.opened.length).toBe(before + 1);
  expect(banner()).toHaveTextContent("Reconnecting…");
  ready(live);
  expect(banner()).toBeNull();
});

// fails if: the count of a drop carries over to the connection of another Room, so the band skips its first 5 s and
// says Still reconnecting about a connection that has not had the chance to open
it("opening another Room while reconnecting starts the count over, as a first connection", async () => {
  const live = await openRoomA();
  act(() => live.latest().drop());
  await act(() => vi.advanceTimersByTimeAsync(20_000));
  expect(banner()).toHaveTextContent("Still reconnecting…");
  const before = live.opened.length;

  act(() => screen.getByRole("link", { name: "Design team" }).click());
  expect(await screen.findByRole("heading", { level: 1, name: "Design team" })).toBeVisible();
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(before));
  expect(banner()).toBeNull();

  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(banner()).toHaveTextContent("Connecting…");
});

const MANAGE = {
  "/api/me": SIGNED_IN,
  "/api/rooms": ROOMS,
  "/api/members": { status: 200, body: { members: [], invites: [] } },
  "/api/rooms/all": { status: 200, body: { rooms: [] } },
};

/** The band right under the header of the page, as design/121-reconnect/areas.pen puts it. */
const bandUnderHeader = (title: string) =>
  screen.getByRole("heading", { level: 1, name: title }).closest("header")?.nextElementSibling;

// fails if: Manage → Members or All rooms says nothing when the browser goes offline, or puts the band elsewhere than
// under the header
it.each([
  ["/manage/members", "Members"],
  ["/manage/rooms", "All rooms"],
])("offline, %s shows the band under the header, and back online it goes", async (path, title) => {
  renderApp(MANAGE, path);
  expect(await screen.findByRole("heading", { level: 1, name: title })).toBeVisible();
  expect(banner()).toBeNull();

  browserGoes("offline");

  expect(banner()).toHaveTextContent(
    "You're offline. Check your internet connection. Messages will be sent when you're back online.",
  );
  expect(bandUnderHeader(title)).toContainElement(banner());
  browserGoes("online");
  expect(banner()).toBeNull();
});
