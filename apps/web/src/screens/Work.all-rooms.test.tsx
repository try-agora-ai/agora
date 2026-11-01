import { JoinRoomBody } from "@agora/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NO_EVENTS, ROOM_A, ROOM_B, renderApp, SIGNED_IN, sidebar, USER, WORKSPACE } from "../testing/render-app.tsx";
import { applyAppStyles } from "../testing/styles.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const BEA_ID = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6";
const OLGA_ID = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b9";
const AS_MEMBER = { status: 200, body: { user: USER, workspace: { ...WORKSPACE, role: "member" } } };
const MY_ROOMS = { status: 200, body: { rooms: [ROOM_B] } };
const ALL_ROOMS = {
  status: 200,
  body: {
    rooms: [
      {
        ...ROOM_A,
        admins: [{ userId: BEA_ID, name: "Bea Souza" }],
        memberCount: 4,
        isMember: false,
      },
      {
        ...ROOM_B,
        admins: [
          { userId: USER.id, name: USER.name },
          { userId: BEA_ID, name: "Bea Souza" },
        ],
        memberCount: 2,
        isMember: true,
      },
    ],
  },
};
const entry = (userId: string, ownerName: string, room: typeof ROOM_A, openedAt: string) => ({
  userId,
  ownerName,
  roomId: room.id,
  roomName: room.name,
  openedAt,
});
const OWNERS = [
  { userId: USER.id, name: USER.name },
  { userId: OLGA_ID, name: "Olga Prado" },
];
const LOG = {
  status: 200,
  body: {
    entries: [
      entry(USER.id, USER.name, ROOM_A, "2026-10-16T10:42:00.000Z"),
      entry(OLGA_ID, "Olga Prado", ROOM_B, "2026-10-15T17:08:00.000Z"),
    ],
    owners: OWNERS,
  },
};
const READ_ONLY_ROOM = {
  status: 200,
  body: { ...ROOM_A, members: [{ userId: BEA_ID, name: "Bea Souza", role: "admin" }] },
};

const roomRows = () =>
  within(screen.getByRole("list", { name: "Rooms of the workspace" }))
    .getAllByRole("listitem")
    .map((row) => row.textContent);
const logRows = () =>
  within(screen.getByRole("list", { name: "Access log" }))
    .getAllByRole("listitem")
    .map((row) => row.textContent?.replace(/·.*$/, ""));

// fails if: Manage does not lead an Owner to All rooms, or it misses a Room they are not in, an admin, the count of
// members or which Rooms they are a member of
it("Manage leads to All rooms, with every Room of the workspace, its admins, how many members and the Owner's own", async () => {
  renderApp({
    "/api/me": SIGNED_IN,
    "/api/rooms": MY_ROOMS,
    "/api/members": { status: 200, body: { members: [], invites: [] } },
    "/api/rooms/all": ALL_ROOMS,
  });

  await screen.findByRole("navigation", { name: "Sidebar" });
  fireEvent.click(within(sidebar()).getByRole("button", { name: "Manage" }));
  fireEvent.click(await within(sidebar()).findByRole("link", { name: "All Rooms" }));

  expect(await screen.findByRole("heading", { level: 1, name: "All rooms" })).toBeVisible();
  expect(window.location.pathname).toBe("/manage/rooms");
  expect(within(sidebar()).getByRole("link", { name: "All Rooms" })).toHaveAttribute("aria-current", "page");
  expect(
    screen.getByText("Every Room in Acme. Opening a Room you're not in is recorded in the Access log."),
  ).toBeVisible();
  expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Rooms", "Access log"]);
  await waitFor(() =>
    expect(roomRows()).toEqual(["Product launchBea Souza4", "Design teamMemberAda Lovelace, Bea Souza2"]),
  );
});

// fails if: a Room opened from All rooms is not read-only for an Owner outside it, or it enters their Work list
it("an Owner opens a Room they are not in from All rooms: read-only, and not added to the Work sidebar", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": MY_ROOMS,
      "/api/rooms/all": ALL_ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: READ_ONLY_ROOM,
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
    },
    "/manage/rooms",
  );

  fireEvent.click(await screen.findByRole("link", { name: /Product launch/ }));

  expect(await screen.findByRole("region", { name: "Read-only" })).toBeVisible();
  expect(window.location.pathname).toBe(`/rooms/${ROOM_A.id}`);
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();
  expect(within(sidebar()).queryByRole("link", { name: "Product launch" })).toBeNull();
  expect(within(sidebar()).getByRole("link", { name: "Design team" })).not.toHaveAttribute("aria-current");
});

// fails if: after Join Room the Room stays out of the Owner's Work sidebar
it("after Join Room the Room joins the Owner's Work sidebar, selected", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": MY_ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: READ_ONLY_ROOM,
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
      [`POST /api/rooms/${ROOM_A.id}/join`]: {
        status: 201,
        body: {
          seq: 1,
          eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
          type: "member.added",
          author: { type: "user", id: USER.id },
          payload: { userId: USER.id, name: USER.name },
          createdAt: "2026-10-16T10:00:00.000Z",
        },
      },
    },
    `/rooms/${ROOM_A.id}`,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Join Room" }));

  expect(await within(sidebar()).findByRole("link", { name: "Product launch" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.getByRole("textbox", { name: "Message" })).toBeVisible();
});

// fails if: the Room joins the sidebar with the name it had when it was opened, not the one its log gives now (#485)
it("Join Room on a Room renamed after it was opened puts the new name in the Work sidebar", async () => {
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": MY_ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: READ_ONLY_ROOM,
      [`/api/rooms/${ROOM_A.id}/events`]: {
        status: 200,
        body: {
          events: [
            {
              seq: 1,
              eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
              type: "room.renamed",
              author: { type: "user", id: BEA_ID },
              payload: { name: "Launch v2" },
              createdAt: "2026-10-16T09:00:00.000Z",
            },
          ],
          lastSeq: 1,
        },
      },
      [`POST /api/rooms/${ROOM_A.id}/join`]: {
        status: 201,
        body: { ...JOINED_EVENT, seq: 2, eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000002" },
      },
    },
    `/rooms/${ROOM_A.id}`,
  );

  fireEvent.click(await screen.findByRole("button", { name: "Join Room" }));

  expect(await within(sidebar()).findByRole("link", { name: "Launch v2" })).toHaveAttribute("aria-current", "page");
  expect(within(sidebar()).queryByRole("link", { name: "Product launch" })).toBeNull();
});

const JOINED_EVENT = {
  seq: 1,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
  type: "member.added",
  author: { type: "user", id: USER.id },
  payload: { userId: USER.id, name: USER.name },
  createdAt: "2026-10-16T10:00:00.000Z",
};

const JOINED = {
  seq: 1,
  eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000001",
  type: "member.added",
  author: { type: "user", id: USER.id },
  payload: { userId: USER.id, name: USER.name },
  createdAt: "2026-10-16T10:00:00.000Z",
};

// fails if: a list asked before the Owner joined, and answered after, takes the Room just joined out of the sidebar
it("a list asked before Join Room, and answered after it, keeps the Room in the Work sidebar", async () => {
  const { promise: list, resolve: release } = Promise.withResolvers<{ status: number; body: unknown }>();
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": list,
      [`/api/rooms/${ROOM_A.id}`]: READ_ONLY_ROOM,
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
      [`POST /api/rooms/${ROOM_A.id}/join`]: { status: 201, body: JOINED },
    },
    `/rooms/${ROOM_A.id}`,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Join Room" }));
  expect(await within(sidebar()).findByRole("link", { name: "Product launch" })).toBeVisible();

  await act(async () => release(MY_ROOMS));

  // The list goes through the fake fetch and the contract check after the act; wait for it to show (#187).
  expect(await within(sidebar()).findByRole("link", { name: "Design team" })).toBeVisible();
  expect(within(sidebar()).getByRole("link", { name: "Product launch" })).toHaveAttribute("aria-current", "page");
});

// fails if: the Owner joining in another tab, heard live as member.added, gives this tab the composer but leaves the
// Room out of its Work sidebar
it("an Owner who joins the Room in another tab gets it in the Work sidebar of this one", async () => {
  const { live } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": MY_ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: READ_ONLY_ROOM,
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
    },
    `/rooms/${ROOM_A.id}`,
  );
  expect(await screen.findByRole("region", { name: "Read-only" })).toBeVisible();
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));

  act(() => source.emit("room.event", { roomId: ROOM_A.id, event: JOINED }, "1"));

  expect(await screen.findByRole("textbox", { name: "Message" })).toBeVisible();
  expect(await within(sidebar()).findByRole("link", { name: "Product launch" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

// fails if: an Owner who leaves a Room loses it entirely instead of going back to reading it
it("an Owner who leaves a Room goes back to reading it, and it leaves the Work sidebar", async () => {
  const member = {
    status: 200,
    body: {
      ...ROOM_B,
      members: [
        { userId: USER.id, name: USER.name, role: "member" },
        { userId: BEA_ID, name: "Bea Souza", role: "admin" },
      ],
    },
  };
  const reading = { status: 200, body: { ...ROOM_B, members: [{ userId: BEA_ID, name: "Bea Souza", role: "admin" }] } };
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": MY_ROOMS,
      [`/api/rooms/${ROOM_B.id}`]: [member, reading],
      [`/api/rooms/${ROOM_B.id}/events`]: [NO_EVENTS, NO_EVENTS],
      [`DELETE /api/rooms/${ROOM_B.id}/members/${USER.id}`]: {
        status: 201,
        body: {
          seq: 1,
          eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000002",
          type: "member.removed",
          author: { type: "user", id: USER.id },
          payload: { userId: USER.id, name: USER.name },
          createdAt: "2026-10-16T10:00:00.000Z",
        },
      },
    },
    `/rooms/${ROOM_B.id}`,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Room settings" }));
  const panel = screen.getByRole("complementary", { name: "Room settings" });
  fireEvent.keyDown(within(panel).getByRole("button", { name: `Actions for ${USER.name} (you)` }), { key: "Enter" });
  fireEvent.click(screen.getByRole("menuitem", { name: "Leave Room" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Leave" }));

  expect(await screen.findByRole("region", { name: "Read-only" })).toBeVisible();
  expect(within(sidebar()).queryByRole("link", { name: "Design team" })).toBeNull();
});

// fails if: a list asked before the Owner left the Room, and answered after, puts the Room back in the sidebar
it("a list asked before the Owner leaves a Room, and answered after it, keeps the Room out of the Work sidebar", async () => {
  const { promise: list, resolve: release } = Promise.withResolvers<{ status: number; body: unknown }>();
  const member = {
    status: 200,
    body: {
      ...ROOM_B,
      members: [
        { userId: USER.id, name: USER.name, role: "member" },
        { userId: BEA_ID, name: "Bea Souza", role: "admin" },
      ],
    },
  };
  const reading = { status: 200, body: { ...ROOM_B, members: [{ userId: BEA_ID, name: "Bea Souza", role: "admin" }] } };
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": list,
      [`/api/rooms/${ROOM_B.id}`]: [member, reading],
      [`/api/rooms/${ROOM_B.id}/events`]: [NO_EVENTS, NO_EVENTS],
      [`DELETE /api/rooms/${ROOM_B.id}/members/${USER.id}`]: {
        status: 201,
        body: { ...JOINED, eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000004", type: "member.removed" },
      },
    },
    `/rooms/${ROOM_B.id}`,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Room settings" }));
  const panel = screen.getByRole("complementary", { name: "Room settings" });
  fireEvent.keyDown(within(panel).getByRole("button", { name: `Actions for ${USER.name} (you)` }), { key: "Enter" });
  fireEvent.click(screen.getByRole("menuitem", { name: "Leave Room" }));
  fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Leave" }));
  expect(await screen.findByRole("region", { name: "Read-only" })).toBeVisible();

  await act(async () => release({ status: 200, body: { rooms: [ROOM_A, ROOM_B] } }));

  expect(await within(sidebar()).findByRole("link", { name: "Product launch" })).toBeVisible();
  expect(within(sidebar()).queryByRole("link", { name: "Design team" })).toBeNull();
});

// fails if: an Owner removed by an admin while the Room is open reads it again but keeps it in the Work sidebar
it("an Owner removed by an admin while the Room is open goes back to reading it, and it leaves the Work sidebar", async () => {
  const member = {
    status: 200,
    body: {
      ...ROOM_B,
      members: [
        { userId: USER.id, name: USER.name, role: "member" },
        { userId: BEA_ID, name: "Bea Souza", role: "admin" },
      ],
    },
  };
  const reading = { status: 200, body: { ...ROOM_B, members: [{ userId: BEA_ID, name: "Bea Souza", role: "admin" }] } };
  const { api, live } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": MY_ROOMS,
      [`/api/rooms/${ROOM_B.id}`]: [member, reading],
      [`/api/rooms/${ROOM_B.id}/events`]: [NO_EVENTS, NO_EVENTS],
    },
    `/rooms/${ROOM_B.id}`,
  );
  expect(await screen.findByRole("textbox", { name: "Message" })).toBeVisible();
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));

  act(() =>
    source.emit(
      "room.event",
      {
        roomId: ROOM_B.id,
        event: {
          seq: 1,
          eventId: "0199e5c2-7f3a-7b4c-8d5e-000000000003",
          type: "member.removed",
          author: { type: "user", id: BEA_ID },
          payload: { userId: USER.id, name: USER.name },
          createdAt: "2026-10-16T10:00:00.000Z",
        },
      },
      "1",
    ),
  );

  await waitFor(() => expect(within(sidebar()).queryByRole("link", { name: "Design team" })).toBeNull());
  // The Room is read again, now as a reader.
  await waitFor(() => expect(screen.getByRole("region", { name: "Read-only" })).toBeVisible());
  expect(api.requests.filter((request) => request === `GET /api/rooms/${ROOM_B.id}`)).toHaveLength(2);
});

// fails if: the Access log misses who opened which Room, or its filters do not ask the API for one Room or one Owner
it("the Access log tab lists who opened which Room and when, filtered by Room and by Owner", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": MY_ROOMS,
      "/api/rooms/all": ALL_ROOMS,
      "/api/rooms/access-log": LOG,
      [`/api/rooms/access-log?roomId=${encodeURIComponent(ROOM_A.id)}`]: {
        status: 200,
        body: { entries: [entry(USER.id, USER.name, ROOM_A, "2026-10-16T10:42:00.000Z")], owners: OWNERS },
      },
      [`/api/rooms/access-log?roomId=${encodeURIComponent(ROOM_A.id)}&userId=${encodeURIComponent(OLGA_ID)}`]: {
        status: 200,
        body: { entries: [], owners: OWNERS },
      },
    },
    "/manage/rooms",
  );
  await screen.findByRole("heading", { level: 1, name: "All rooms" });

  fireEvent.mouseDown(screen.getByRole("tab", { name: "Access log" }));
  await waitFor(() =>
    expect(logRows()).toEqual(["ALAda LovelaceProduct launchOct 16 ", "OPOlga PradoDesign teamOct 15 "]),
  );
  // #481: the columns of the log are steps of the spacing scale.
  applyAppStyles();
  const row = within(screen.getByRole("list", { name: "Access log" })).getAllByRole("listitem")[0];
  if (!row) throw new Error("The log has no row");
  expect(getComputedStyle(row).gridTemplateColumns).toBe(
    "minmax(0,1fr) calc(var(--spacing) * 60) calc(var(--spacing) * 50)",
  );

  fireEvent.keyDown(screen.getByRole("button", { name: "Room: All rooms" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Product launch" }));
  await waitFor(() => expect(logRows()).toEqual(["ALAda LovelaceProduct launchOct 16 "]));

  fireEvent.keyDown(screen.getByRole("button", { name: "Owner: All Owners" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Olga Prado" }));
  expect(await screen.findByText("No Owner has opened a Room they're not in yet.")).toBeVisible();
  expect(api.requests.filter((request) => request.includes("access-log"))).toEqual([
    "GET /api/rooms/access-log",
    `GET /api/rooms/access-log?roomId=${encodeURIComponent(ROOM_A.id)}`,
    `GET /api/rooms/access-log?roomId=${encodeURIComponent(ROOM_A.id)}&userId=${encodeURIComponent(OLGA_ID)}`,
  ]);
});

// fails if: the filter by Owner offers only the Owners of the entries shown, so one whose openings are all older than
// the most recent entries cannot be chosen
it("the filter by Owner offers every Owner the API names, even one with no entry among those shown", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(2026, 9, 28, 12) });
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": MY_ROOMS,
      "/api/rooms/all": ALL_ROOMS,
      "/api/rooms/access-log": {
        status: 200,
        body: { entries: [entry(USER.id, USER.name, ROOM_A, "2026-10-16T10:42:00.000Z")], owners: OWNERS },
      },
    },
    "/manage/rooms",
  );
  await screen.findByRole("heading", { level: 1, name: "All rooms" });
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Access log" }));
  await waitFor(() => expect(logRows()).toEqual(["ALAda LovelaceProduct launchOct 16 "]));

  fireEvent.keyDown(screen.getByRole("button", { name: "Owner: All Owners" }), { key: "Enter" });

  expect((await screen.findAllByRole("menuitemradio")).map((item) => item.textContent)).toEqual([
    "All Owners",
    "Ada Lovelace",
    "Olga Prado",
  ]);
});

// fails if: a member of the workspace reaches All rooms by its address, or sees Manage
it("a member of the workspace has no Manage, and the address of All rooms gives them Work", async () => {
  const { api } = renderApp({ "/api/me": AS_MEMBER, "/api/rooms": MY_ROOMS }, "/manage/rooms");

  const nav = await screen.findByRole("navigation", { name: "Sidebar" });
  expect(await within(nav).findByRole("link", { name: "Design team" })).toBeVisible();
  expect(within(sidebar()).queryByRole("button", { name: "Manage" })).toBeNull();
  expect(screen.queryByRole("heading", { level: 1, name: "All rooms" })).toBeNull();
  expect(api.requests).not.toContain("GET /api/rooms/all");
});

// fails if: a 503 makes Join Room forget its eventId and turn the next attempt into another change
it("Join Room retries a 503 with the same eventId", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": MY_ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: READ_ONLY_ROOM,
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
      [`/api/rooms/${ROOM_A.id}/runs/attention`]: { status: 200, body: { runs: [] } },
      [`POST /api/rooms/${ROOM_A.id}/join`]: [
        { status: 503, body: {} },
        { status: 201, body: JOINED },
      ],
      [`POST /api/rooms/${ROOM_A.id}/read`]: { status: 204, body: null },
    },
    `/rooms/${ROOM_A.id}`,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Join Room" }));
  await screen.findByText("Couldn't join. Try again.");
  fireEvent.click(screen.getByRole("button", { name: "Join Room" }));
  await screen.findByRole("textbox", { name: "Message" });
  const [first, again] = api.bodies
    .filter((body) => JoinRoomBody.safeParse(body).success)
    .map((body) => JoinRoomBody.parse(body));
  expect(again?.eventId).toBe(first?.eventId);
});

// fails if: Access log has no recovery action or retry rereads the Rooms list
// fails if: opening a Room from All rooms leaves Work's shell, reading the list of Rooms again (#474)
it("a Room opened from All rooms opens beside the same sidebar, without reading the list of Rooms again", async () => {
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms": MY_ROOMS,
      "/api/rooms/all": ALL_ROOMS,
      [`/api/rooms/${ROOM_A.id}`]: READ_ONLY_ROOM,
      [`/api/rooms/${ROOM_A.id}/events`]: NO_EVENTS,
    },
    "/manage/rooms",
  );
  const rooms = await screen.findByRole("list", { name: "Rooms of the workspace" });

  fireEvent.click(within(rooms).getByRole("link", { name: /Product launch/ }));

  expect(await screen.findByRole("heading", { level: 1, name: "Product launch" })).toBeVisible();
  expect(window.location.pathname).toBe(`/rooms/${ROOM_A.id}`);
  expect(api.requests.filter((request) => request === "GET /api/rooms")).toHaveLength(1);
});

// fails if: All rooms that fails to load does not say so as Library's lists do, with Try again (#433, #452)
it("All rooms that fails to load says Couldn’t load Rooms, and Try again reads it again", async () => {
  const first = Promise.withResolvers<{ status: number; body: unknown }>();
  renderApp({ "/api/me": SIGNED_IN, "/api/rooms/all": [first.promise, ALL_ROOMS] }, "/manage/rooms");
  expect(await screen.findByRole("status", { name: "Loading Rooms" })).toBeInTheDocument();
  first.resolve({ status: 503, body: {} });

  expect(await screen.findByRole("heading", { name: "Couldn’t load Rooms" })).toBeVisible();
  expect(screen.getByRole("heading", { level: 1, name: "All rooms" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("list", { name: "Rooms of the workspace" })).toBeVisible();
  expect(screen.queryByRole("status", { name: "Loading Rooms" })).toBeNull();
});

it("Access log retries only its failed reading", async () => {
  const api = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms/all": ALL_ROOMS,
      "/api/rooms/access-log": [{ status: 503, body: {} }, LOG],
    },
    "/manage/rooms",
  );
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Access log" }));
  await screen.findByRole("alert");
  const before = api.api.requests.length;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByRole("list", { name: "Access log" });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("status", { name: "Loading the Access log" })).toBeNull();
  expect(api.api.requests.slice(before)).toEqual(["GET /api/rooms/access-log"]);
});

// fails if: a changed filter keeps the old entries or error while the current reading is pending
it.each([
  { label: "Room: All rooms", choice: "Product launch", query: `roomId=${ROOM_A.id}` },
  { label: "Owner: All Owners", choice: "Ada Lovelace", query: `userId=${USER.id}` },
])("Access log clears the previous result while $label changes", async ({ label, choice, query }) => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  const filtered = `/api/rooms/access-log?${query}`;
  const { api } = renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms/all": ALL_ROOMS,
      "/api/rooms/access-log": LOG,
      [filtered]: [held.promise, { status: 200, body: { entries: [], owners: OWNERS } }],
    },
    "/manage/rooms",
  );
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Access log" }));
  await screen.findByRole("list", { name: "Access log" });
  fireEvent.keyDown(screen.getByRole("button", { name: label }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: choice }));
  await waitFor(() => expect(api.requests).toContain(`GET ${filtered}`));
  expect(screen.queryByRole("list", { name: "Access log" })).toBeNull();
  // #433: the Library's loading, which shows its skeleton only once the reading is slow (#111).
  expect(
    within(screen.getByRole("tabpanel")).getByRole("status", { name: "Loading the Access log" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  await act(async () => held.resolve({ status: 503, body: {} }));
  await screen.findByRole("alert");
  const before = api.requests.length;
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("No Owner has opened a Room they're not in yet.");
  // fails if: retry loses the current filter or repeats an unrelated reading
  expect(api.requests.slice(before)).toEqual([`GET ${filtered}`]);
});

// fails if: changing a failed Access log filter leaves Try again attached to the old error
it("Access log clears an old error before reading the new filter", async () => {
  const held = Promise.withResolvers<{ status: number; body: unknown }>();
  renderApp(
    {
      "/api/me": SIGNED_IN,
      "/api/rooms/all": ALL_ROOMS,
      "/api/rooms/access-log": { status: 503, body: {} },
      [`/api/rooms/access-log?roomId=${ROOM_A.id}`]: held.promise,
    },
    "/manage/rooms",
  );
  fireEvent.mouseDown(await screen.findByRole("tab", { name: "Access log" }));
  await screen.findByRole("alert");
  fireEvent.keyDown(screen.getByRole("button", { name: "Room: All rooms" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "Product launch" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  // #433: the Library's loading, which shows its skeleton only once the reading is slow (#111).
  expect(
    within(screen.getByRole("tabpanel")).getByRole("status", { name: "Loading the Access log" }),
  ).toBeInTheDocument();
  await act(async () => held.resolve(LOG));
  await screen.findByRole("list", { name: "Access log" });
});

// fails if: the Access log keeps its own year or 24-hour formatting after the shared formatter changes
it.each([
  [2026, "Oct 16 · 12:05 AM"],
  [2027, "Oct 16, 2026 · 12:05 AM"],
] as const)(
  "the Access log formats dates and midnight consistently when the current year is %i",
  async (year, expected) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(year, 9, 28, 12) });
    renderApp(
      {
        "/api/me": SIGNED_IN,
        "/api/rooms": MY_ROOMS,
        "/api/rooms/all": ALL_ROOMS,
        "/api/rooms/access-log": {
          status: 200,
          body: {
            entries: [entry(USER.id, USER.name, ROOM_A, new Date(2026, 9, 16, 0, 5, 9).toISOString())],
            owners: OWNERS,
          },
        },
      },
      "/manage/rooms",
    );
    await screen.findByRole("heading", { level: 1, name: "All rooms" });
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Access log" }));
    expect(await screen.findByText(expected)).toBeVisible();
  },
);
