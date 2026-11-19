import { AddRoomMemberBody, ChangeRoomMemberRoleBody } from "@agora/contracts";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { writes } from "@/testing/requests.ts";
import { ADMIN_FLAGS, roomAs } from "@/testing/web-fixtures.ts";
import { RoomView } from "./room-view.tsx";

const ADA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4",
  name: "Ada Lovelace",
  email: "ada@example.com",
  photoVersion: null,
};
const BEA = {
  id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6",
  name: "Bea Souza",
  email: "bea@example.com",
  photoVersion: null,
};
const CY_ID = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b7";
const DAN_ID = "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b8";
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const member = (userId: string, name: string, role: "admin" | "member", status: "active" | "suspended" = "active") => ({
  userId,
  name,
  role,
  status,
});
const roomWith = (...members: ReturnType<typeof member>[]) => ({
  id: ROOM_ID,
  name: "Product launch",
  createdAt: "2026-10-02T10:00:00.000Z",
  members,
});
const ROOM = roomWith(member(ADA.id, ADA.name, "admin"), member(BEA.id, BEA.name, "member"));
type Room = typeof ROOM;

const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const DETAIL = `/api/rooms/${ROOM_ID}`;
const CANDIDATES = `/api/rooms/${ROOM_ID}/candidates`;
const MEMBERS = `POST /api/rooms/${ROOM_ID}/members`;
const COLLECTIONS = `/api/rooms/${ROOM_ID}/collections`;
// #420: the Room read again once Bea's promotion is in the log, with the flags the API gives an admin.
const BEA_PROMOTED = {
  status: 200,
  body: { ...roomWith(member(ADA.id, ADA.name, "admin"), member(BEA.id, BEA.name, "admin")), ...ADMIN_FLAGS },
};
const memberRoute = (method: "PATCH" | "DELETE", userId: string) => `${method} /api/rooms/${ROOM_ID}/members/${userId}`;

type ChangeType = "member.added" | "member.removed" | "member.promoted" | "member.demoted";
const change = (seq: number, type: ChangeType, authorId: string, target: { id: string; name: string }) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type,
  author: { type: "user", id: authorId },
  payload: { userId: target.id, name: target.name },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const page = (events: unknown[], lastSeq: number) => ({ status: 200, body: { events, lastSeq } });
const EMPTY = page([], 0);
const stored = (seq: number, type: ChangeType, target: { id: string; name: string }) => ({
  status: 201,
  body: change(seq, type, ADA.id, target),
});
const refused = (status: number, code: string, detail: string) => ({
  status,
  body: { type: "about:blank", title: "Refused", status, code, detail },
});

function renderRoom(
  routes: Parameters<typeof fakeApiFetch>[0],
  user: typeof ADA = ADA,
  room: Room = ROOM,
  onMessage?: (userId: string) => Promise<string | null>,
) {
  const api = fakeApiFetch({
    [COLLECTIONS.replace(/collections$/, "knowledge")]: { status: 200, body: { brought: [], required: [] } },
    [COLLECTIONS]: { status: 200, body: { collections: [] } },
    // #422: the panel also reads the Tools of the Room's agents.
    [`/api/rooms/${ROOM_ID}/tools`]: { status: 200, body: { tools: [], canManageTools: false } },
    ...routes,
  });
  const live = fakeRealtime();
  const removed: string[] = [];
  render(
    <RoomView
      navigate={() => undefined}
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={roomAs(room, user.id)}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => removed.push(room.id)}
      onMessage={onMessage}
    />,
  );
  return { ...api, live, removed };
}

async function openMembers() {
  fireEvent.click(await screen.findByRole("button", { description: "Open Room details" }));
  return screen.getByRole("complementary", { name: "Room details" });
}

const rowOf = (panel: HTMLElement, name: string) => within(panel).getByRole("listitem", { name });
const rows = (panel: HTMLElement) =>
  within(panel)
    .getAllByRole("listitem")
    .map((row) => row.textContent);

/** Opens the actions menu of a row and returns the names of its items. */
function openActions(panel: HTMLElement, name: string): string[] {
  fireEvent.keyDown(within(rowOf(panel, name)).getByRole("button", { name: `Actions for ${name}` }), { key: "Enter" });
  return screen.getAllByRole("menuitem").map((item) => item.textContent ?? "");
}
const choose = (item: string | RegExp) => fireEvent.click(screen.getByRole("menuitem", { name: item }));

const TWO_ADMINS = roomWith(
  member(ADA.id, ADA.name, "admin"),
  member(BEA.id, BEA.name, "member"),
  member(CY_ID, "Cy Prado", "admin"),
);

// fails if: the panel misses a member or a role, or an admin does not get Add people
it("an admin sees the members with their roles and Add people", async () => {
  renderRoom({ [EVENTS]: EMPTY }, ADA, TWO_ADMINS);

  const panel = await openMembers();

  expect(rows(panel)).toEqual(["ALAda Lovelace (you)Admin", "BSBea SouzaMember", "CPCy PradoAdmin"]);
  expect(within(panel).getByRole("button", { name: "Add people" })).toBeEnabled();
});

// fails if: an admin does not see the actions of an admin on a member, on another admin or on their own row
// One menu per case: the three in one test took over 2.5 s with the machine under load (#187).
it.each([
  { row: "a member's", name: "Bea Souza", actions: ["Make admin", "Remove from Room"] },
  { row: "another admin's", name: "Cy Prado", actions: ["Remove admin role", "Remove from Room"] },
  { row: "their own", name: "Ada Lovelace (you)", actions: ["Remove admin role"] },
])("an admin sees the admin actions on $row row", async ({ name, actions }) => {
  renderRoom({ [EVENTS]: EMPTY }, ADA, TWO_ADMINS);

  const panel = await openMembers();

  expect(openActions(panel, name)).toEqual(actions);
});

// fails if: a member sees Add people or any admin action, or cannot leave
it("a member sees the list without Add people or row actions and leaves from Settings", async () => {
  renderRoom({ [EVENTS]: EMPTY }, BEA);
  await screen.findByText("This is the start of Product launch");
  expect(screen.queryByRole("button", { name: "Add people" })).toBeNull();

  const panel = await openMembers();

  expect(within(panel).queryByRole("button", { name: "Add people" })).toBeNull();
  expect(within(rowOf(panel, "Ada Lovelace")).queryByRole("button")).toBeNull();
  expect(within(rowOf(panel, "Bea Souza (you)")).queryByRole("button")).toBeNull();
  fireEvent.click(within(panel).getByRole("button", { name: "Settings" }));
  expect(within(panel).getByRole("button", { name: "Leave Room" })).toBeEnabled();
});

// fails if: the step offers the wrong people, the search does not filter, or the chosen people are not added
it("Add people lists the workspace's people outside the Room, filters by name or email, and adds the chosen ones", async () => {
  const api = renderRoom({
    [EVENTS]: EMPTY,
    [CANDIDATES]: {
      status: 200,
      body: {
        people: [
          { userId: CY_ID, name: "Cy Prado", email: "cy@example.com", missingCollections: [] },
          { userId: DAN_ID, name: "Dan Reis", email: "dan@example.com", missingCollections: [] },
        ],
      },
    },
    [MEMBERS]: [
      stored(1, "member.added", { id: CY_ID, name: "Cy Prado" }),
      stored(2, "member.added", { id: DAN_ID, name: "Dan Reis" }),
    ],
  });
  const panel = await openMembers();

  fireEvent.click(within(panel).getByRole("button", { name: "Add people" }));
  const step = within(panel).getByRole("region", { name: /^Add people to / });
  expect(within(step).getByText("People in Acme workspace")).toBeVisible();
  await within(step).findByRole("checkbox", { name: /Cy Prado/ });
  fireEvent.change(within(step).getByRole("searchbox", { name: "Search people" }), { target: { value: "dan@" } });
  expect(
    within(step)
      .getAllByRole("checkbox")
      .map((option) => option.closest("label")?.textContent),
  ).toEqual(["DRDan Reisdan@example.com"]);
  fireEvent.click(within(step).getByRole("checkbox", { name: /Dan Reis/ }));
  fireEvent.change(within(step).getByRole("searchbox", { name: "Search people" }), { target: { value: "" } });
  fireEvent.click(within(step).getByRole("checkbox", { name: /Cy Prado/ }));
  fireEvent.click(within(step).getByRole("button", { name: "Add 2 members" }));

  await waitFor(() => expect(within(panel).queryByRole("region", { name: /^Add people to / })).toBeNull());
  expect(
    AddRoomMemberBody.array()
      .parse(api.bodies)
      .map((body) => body.userId),
  ).toEqual([DAN_ID, CY_ID]);
  await waitFor(() => expect(rows(panel)).toHaveLength(4));
});

// fails if: Make admin does not ask the API, or the panel keeps the old role
it("Make admin promotes the member, and the panel shows them as Admin", async () => {
  const api = renderRoom({
    [EVENTS]: EMPTY,
    [memberRoute("PATCH", BEA.id)]: stored(1, "member.promoted", BEA),
  });
  const panel = await openMembers();

  openActions(panel, "Bea Souza");
  choose("Make admin");

  await waitFor(() => expect(rows(panel)).toEqual(["ALAda Lovelace (you)Admin", "BSBea SouzaAdmin"]));
  expect(
    ChangeRoomMemberRoleBody.array()
      .parse(api.bodies)
      .map((body) => body.role),
  ).toEqual(["admin"]);
});

// fails if: the only admin can choose an action that would leave the Room without an admin, or is not told why not
it("the only admin cannot remove their role in People or leave in Settings", async () => {
  const api = renderRoom({ [EVENTS]: EMPTY });
  const panel = await openMembers();

  expect(openActions(panel, "Ada Lovelace (you)")).toEqual([
    "Remove admin roleProduct launch needs at least one admin. Make someone else an admin first.",
  ]);
  expect(screen.getAllByRole("menuitem").map((item) => item.getAttribute("aria-disabled"))).toEqual(["true"]);
  choose(/Remove admin role/);
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  fireEvent.click(within(panel).getByRole("button", { name: "Settings" }));
  expect(within(panel).getByRole("button", { name: "Leave Room" })).toBeDisabled();
  expect(
    within(panel).getByText("Product launch needs at least one admin. Make someone else an admin first."),
  ).toBeVisible();

  expect(writes(api.requests)).toEqual([]);
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

// fails if: a change of role the API refuses (another admin left at the same moment) is not shown to the person
it("when the API refuses a change of role anyway, the panel says which change failed and why", async () => {
  renderRoom(
    {
      [EVENTS]: EMPTY,
      [memberRoute("PATCH", ADA.id)]: refused(
        409,
        "last_admin",
        "A Room always keeps an admin. Make another member an admin first.",
      ),
    },
    ADA,
    roomWith(member(ADA.id, ADA.name, "admin"), member(BEA.id, BEA.name, "admin")),
  );
  const panel = await openMembers();

  openActions(panel, "Ada Lovelace (you)");
  choose("Remove admin role");

  expect(await within(panel).findByRole("alert")).toHaveTextContent(
    "Couldn't remove your admin role. A Room always keeps an admin. Make another member an admin first.",
  );
  expect(rows(panel)).toEqual(["ALAda Lovelace (you)Admin", "BSBea SouzaAdmin"]);
});

// fails if: a failed promotion does not name the person it was for
it("a promotion that cannot reach the API says who could not be made an admin", async () => {
  renderRoom({ [EVENTS]: EMPTY, [memberRoute("PATCH", BEA.id)]: new Error("connection lost") });
  const panel = await openMembers();

  openActions(panel, "Bea Souza");
  choose("Make admin");

  expect(await within(panel).findByRole("alert")).toHaveTextContent(
    "Couldn't make Bea Souza an admin. Could not reach Agora.",
  );
});

// fails if: Remove from Room acts without confirmation, or does not remove the person
it("Remove from Room asks for confirmation, then removes the person", async () => {
  const api = renderRoom({
    [EVENTS]: EMPTY,
    [memberRoute("DELETE", BEA.id)]: stored(1, "member.removed", BEA),
  });
  const panel = await openMembers();

  openActions(panel, "Bea Souza");
  choose("Remove from Room");
  const alert = await screen.findByRole("alertdialog", { name: "Remove Bea Souza from Product launch?" });
  expect(alert).toHaveAccessibleDescription(
    "Bea loses access to Product launch and its conversation right away. An admin can add Bea again later.",
  );
  expect(within(alert).getByRole("button", { name: "Cancel" })).toHaveFocus();
  expect(writes(api.requests)).toEqual([]);
  fireEvent.click(within(alert).getByRole("button", { name: "Remove" }));

  await waitFor(() => expect(rows(panel)).toEqual(["ALAda Lovelace (you)Admin"]));
  expect(screen.queryByRole("alertdialog")).toBeNull();
});

// fails if: the alert does not show that the removal is on its way, or lets the person cancel or confirm it twice
it("while a removal is on its way, the alert says so and its buttons wait", async () => {
  const answer = Promise.withResolvers<{ status: number; body: unknown }>();
  renderRoom({ [EVENTS]: EMPTY, [memberRoute("DELETE", BEA.id)]: answer.promise });
  const panel = await openMembers();
  openActions(panel, "Bea Souza");
  choose("Remove from Room");
  const alert = await screen.findByRole("alertdialog", { name: "Remove Bea Souza from Product launch?" });

  fireEvent.click(within(alert).getByRole("button", { name: "Remove" }));

  expect(await within(alert).findByRole("status")).toHaveTextContent("Removing Bea Souza…");
  expect(within(alert).getByRole("button", { name: "Removing…" })).toBeDisabled();
  expect(within(alert).getByRole("button", { name: "Cancel" })).toBeDisabled();
  expect(within(alert).getByRole("button", { name: "Close" })).toBeDisabled();
  await act(async () => answer.resolve(stored(1, "member.removed", BEA)));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

// fails if: on a second try the error of the first attempt stays in place of the message that the removal is on its way
it("trying a removal again after a failure replaces the error with the removal on its way", async () => {
  const answer = Promise.withResolvers<{ status: number; body: unknown }>();
  renderRoom({ [EVENTS]: EMPTY, [memberRoute("DELETE", BEA.id)]: [new Error("connection lost"), answer.promise] });
  const panel = await openMembers();
  openActions(panel, "Bea Souza");
  choose("Remove from Room");
  const alert = await screen.findByRole("alertdialog", { name: "Remove Bea Souza from Product launch?" });
  fireEvent.click(within(alert).getByRole("button", { name: "Remove" }));
  expect(await within(alert).findByRole("alert")).toHaveTextContent("Could not reach Agora.");

  fireEvent.click(within(alert).getByRole("button", { name: "Remove" }));

  expect(await within(alert).findByRole("status")).toHaveTextContent("Removing Bea Souza…");
  expect(within(alert).queryByRole("alert")).toBeNull();
  expect(within(alert).getByRole("button", { name: "Removing…" })).toBeDisabled();
  await act(async () => answer.resolve(stored(1, "member.removed", BEA)));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
});

// fails if: the only admin trying to leave (another admin left at the same moment) is not told, in the design's words, what to do
it("when the API refuses to let the last admin leave, the alert says to make someone else an admin first", async () => {
  const api = renderRoom(
    {
      [EVENTS]: EMPTY,
      [memberRoute("DELETE", ADA.id)]: refused(409, "last_admin", "A Room always keeps an admin."),
    },
    ADA,
    roomWith(member(ADA.id, ADA.name, "admin"), member(BEA.id, BEA.name, "admin")),
  );
  const panel = await openMembers();
  fireEvent.click(within(panel).getByRole("button", { name: "Settings" }));
  fireEvent.click(within(panel).getByRole("button", { name: "Leave Room" }));
  const alert = await screen.findByRole("alertdialog", { name: "Leave Product launch?" });

  fireEvent.click(within(alert).getByRole("button", { name: "Leave" }));

  expect(await within(alert).findByRole("alert")).toHaveTextContent(
    "You're the only admin of Product launch. Make someone else an admin before you leave.",
  );
  expect(api.removed).toEqual([]);
});

// fails if: leaving the Room keeps it open for the person who left
it("Leave Room, once confirmed, takes the person out and closes the Room for them", async () => {
  const api = renderRoom({ [EVENTS]: EMPTY, [memberRoute("DELETE", BEA.id)]: stored(1, "member.removed", BEA) }, BEA);
  const panel = await openMembers();

  fireEvent.click(within(panel).getByRole("button", { name: "Settings" }));
  fireEvent.click(within(panel).getByRole("button", { name: "Leave Room" }));
  const alert = await screen.findByRole("alertdialog", { name: "Leave Product launch?" });
  expect(alert).toHaveAccessibleDescription(
    "You stop seeing Product launch and its conversation right away. An admin can add you again later.",
  );
  fireEvent.click(within(alert).getByRole("button", { name: "Leave" }));

  await waitFor(() => expect(api.removed).toEqual([ROOM_ID]));
});

// fails if: a change of members is missing from the conversation or reads wrong
it("the conversation shows each change of members as a discreet line", async () => {
  renderRoom({
    [EVENTS]: page(
      [
        change(1, "member.added", ADA.id, BEA),
        change(2, "member.promoted", ADA.id, BEA),
        change(3, "member.demoted", ADA.id, BEA),
        change(4, "member.removed", ADA.id, BEA),
        change(5, "member.added", ADA.id, BEA),
        change(6, "member.removed", BEA.id, BEA),
      ],
      6,
    ),
  });

  await screen.findByText("Bea Souza left the Room");
  expect(screen.getAllByRole("note").map((line) => line.textContent)).toEqual([
    "Ada Lovelace added Bea Souza",
    "Bea Souza is now an admin",
    "Bea Souza is no longer an admin",
    "Ada Lovelace removed Bea Souza",
    "Ada Lovelace added Bea Souza",
    "Bea Souza left the Room",
  ]);
});

// fails if: a person promoted while the Room is open does not get the admin actions until they reload
it("a member promoted while the Room is open gets Add people without reloading", async () => {
  const { live } = renderRoom({ [EVENTS]: EMPTY, [DETAIL]: BEA_PROMOTED }, BEA);
  const panel = await openMembers();
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  expect(within(panel).queryByRole("button", { name: "Add people" })).toBeNull();

  act(() => source.emit("room.event", { roomId: ROOM_ID, event: change(1, "member.promoted", ADA.id, BEA) }, "1"));

  expect(await within(panel).findByRole("button", { name: "Add people" })).toBeEnabled();
  expect(within(screen.getByRole("log", { name: "Conversation" })).getByRole("note")).toHaveTextContent(
    "Bea Souza is now an admin",
  );
});

// fails if: a person removed while the Room is open keeps seeing it
it("a person removed while the Room is open is told the Room is gone", async () => {
  const { live, removed } = renderRoom({ [EVENTS]: EMPTY }, BEA);
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));

  act(() => source.emit("room.ended", { roomId: ROOM_ID, reason: "not_a_member" }));

  expect(removed).toEqual([ROOM_ID]);
});

// fails if: a change of members already in the history the Room opens with does not reach the roles of the panel
it("a promotion already in the history the Room opens with gives the promoted person Add people", async () => {
  renderRoom({ [EVENTS]: page([change(1, "member.promoted", ADA.id, BEA)], 1), [DETAIL]: BEA_PROMOTED }, BEA);
  await screen.findByText("Bea Souza is now an admin");

  const panel = await openMembers();

  expect(rows(panel)).toEqual(["ALAda LovelaceAdmin", "BSBea Souza (you)Admin"]);
  expect(within(panel).getByRole("button", { name: "Add people" })).toBeEnabled();
});

// fails if: the roles follow the order in which answers arrive instead of the order of the log
it("a promotion then a demotion leave the person a member, whatever order the API answers in", async () => {
  const promotedAnswer = Promise.withResolvers<{ status: number; body: unknown }>();
  const demotedAnswer = Promise.withResolvers<{ status: number; body: unknown }>();
  const { live } = renderRoom({ [EVENTS]: EMPTY, [DETAIL]: [promotedAnswer.promise, demotedAnswer.promise] }, BEA);
  const panel = await openMembers();
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));

  act(() => source.emit("room.event", { roomId: ROOM_ID, event: change(1, "member.promoted", ADA.id, BEA) }, "1"));
  act(() => source.emit("room.event", { roomId: ROOM_ID, event: change(2, "member.demoted", ADA.id, BEA) }, "2"));
  await screen.findByText("Bea Souza is no longer an admin");
  await act(async () => {
    demotedAnswer.resolve({ status: 200, body: ROOM });
    promotedAnswer.resolve({
      status: 200,
      body: roomWith(member(ADA.id, ADA.name, "admin"), member(BEA.id, BEA.name, "admin")),
    });
    await Promise.resolve();
  });

  await waitFor(() => expect(rows(panel)).toEqual(["ALAda LovelaceAdmin", "BSBea Souza (you)Member"]));
  expect(within(panel).queryByRole("button", { name: "Add people" })).toBeNull();
});

// fails if: trying again sends another eventId, so an add whose answer was lost after the commit cannot be recovered
it.each([new Error("connection lost"), { status: 503, body: {} }])(
  "trying again after a lost answer sends the same eventId, and the stored add goes back to People (%j)",
  async (failure) => {
    const CY = { id: CY_ID, name: "Cy Prado" };
    const api = renderRoom({
      [EVENTS]: EMPTY,
      [CANDIDATES]: {
        status: 200,
        body: { people: [{ userId: CY_ID, name: CY.name, email: "cy@example.com", missingCollections: [] }] },
      },
      // The first add was stored, but its answer never arrived; the retry finds the stored event (200).
      [MEMBERS]: [failure, { status: 200, body: change(1, "member.added", ADA.id, CY) }],
    });
    const panel = await openMembers();
    fireEvent.click(within(panel).getByRole("button", { name: "Add people" }));
    const step = within(panel).getByRole("region", { name: /^Add people to / });
    fireEvent.click(await within(step).findByRole("checkbox", { name: /Cy Prado/ }));

    fireEvent.click(within(step).getByRole("button", { name: "Add 1 member" }));
    expect(await within(step).findByText("Could not reach Agora.")).toBeVisible();
    fireEvent.click(within(step).getByRole("button", { name: "Add 1 member" }));

    await waitFor(() => expect(within(panel).queryByRole("region", { name: /^Add people to / })).toBeNull());
    const [first, second] = AddRoomMemberBody.array().parse(api.bodies);
    expect(second?.eventId).toBe(first?.eventId);
    expect(rows(panel)).toEqual(["ALAda Lovelace (you)Admin", "BSBea SouzaMember", "CPCy PradoMember"]);
  },
);

// fails if: a suspension or a return reads otherwise than the lines of #3 (P5), a suspension does not name what the
// person lost access to, or one the reconciliation wrote, by the system, breaks the conversation
it("a suspension and a return read as their lines, also when the system wrote the suspension", async () => {
  const COLLECTION_ID = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
  const access = (seq: number, type: "member.suspended" | "member.reinstated", author: unknown) => ({
    seq,
    eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
    type,
    author,
    payload: { userId: BEA.id, name: BEA.name, collections: [{ collectionId: COLLECTION_ID, name: "Sales playbook" }] },
    createdAt: "2026-10-02T10:00:00.000Z",
  });
  renderRoom({
    [EVENTS]: page(
      [
        access(1, "member.suspended", { type: "user", id: ADA.id }),
        access(2, "member.reinstated", { type: "user", id: ADA.id }),
        access(3, "member.suspended", { type: "system" }),
      ],
      3,
    ),
  });

  await screen.findByText("Bea Souza is back");
  expect(screen.getAllByRole("note").map((line) => line.textContent)).toEqual([
    "Bea Souza lost access to Sales playbook and is suspended",
    "Bea Souza is back",
    "Bea Souza lost access to Sales playbook and is suspended",
  ]);
});

const SALES_PLAYBOOK = { collectionId: "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1", name: "Sales playbook" };
const accessChange = (
  seq: number,
  type: "member.suspended" | "member.reinstated",
  target: { id: string; name: string },
) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type,
  author: { type: "system" },
  payload: { userId: target.id, name: target.name, collections: [SALES_PLAYBOOK] },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const WITH_SUSPENDED = roomWith(
  member(ADA.id, ADA.name, "admin"),
  member(BEA.id, BEA.name, "member", "suspended"),
  member(CY_ID, "Cy Prado", "member"),
);

// fails if: the panel leaves out a suspended member, does not mark them "Suspended", or offers an admin anything on
// their row but removing them (#299: Room / Member row, State=Suspended)
it("an admin sees a suspended member marked Suspended, with Remove from Room as the only action", async () => {
  renderRoom({ [EVENTS]: EMPTY }, ADA, WITH_SUSPENDED);

  const panel = await openMembers();

  expect(rows(panel)).toEqual(["ALAda Lovelace (you)Admin", "BSBea SouzaSuspendedMember", "CPCy PradoMember"]);
  expect(within(rowOf(panel, "Bea Souza")).getByText("Suspended")).toBeVisible();
  expect(openActions(panel, "Bea Souza")).toEqual(["Remove from Room"]);
});

// fails if: a member does not see who is suspended, or gets a menu on their row
it("a member sees a suspended member marked Suspended, without a menu on their row", async () => {
  renderRoom({ [EVENTS]: EMPTY }, { ...BEA, id: CY_ID, name: "Cy Prado" }, WITH_SUSPENDED);

  const panel = await openMembers();

  expect(rows(panel)).toEqual(["ALAda LovelaceAdmin", "BSBea SouzaSuspendedMember", "CPCy Prado (you)Member"]);
  expect(within(rowOf(panel, "Bea Souza")).queryByRole("button")).toBeNull();
});

// fails if: a suspension or a return heard live does not reach the panel, or a suspended admin loses the role they get
// back on return (#3, P8)
it("a suspension and a return heard live mark and unmark the member, who keeps their role", async () => {
  const { live } = renderRoom({ [EVENTS]: EMPTY }, ADA, TWO_ADMINS);
  const panel = await openMembers();
  await waitFor(() => expect(live.opened.length).toBeGreaterThan(0));
  const source = live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  const CY = { id: CY_ID, name: "Cy Prado" };

  act(() => source.emit("room.event", { roomId: ROOM_ID, event: accessChange(1, "member.suspended", CY) }, "1"));
  await screen.findByText("Cy Prado lost access to Sales playbook and is suspended");
  expect(rows(panel)).toEqual(["ALAda Lovelace (you)Admin", "BSBea SouzaMember", "CPCy PradoSuspendedAdmin"]);

  act(() => source.emit("room.event", { roomId: ROOM_ID, event: accessChange(2, "member.reinstated", CY) }, "2"));
  await screen.findByText("Cy Prado is back");
  expect(rows(panel)).toEqual(["ALAda Lovelace (you)Admin", "BSBea SouzaMember", "CPCy PradoAdmin"]);
});

// fails if: a suspended admin counts as an admin who can take over, so the only active admin is offered a way out
// the API refuses (#3, P8: a suspended admin is not an active one)
it("beside a suspended admin, the only active admin cannot remove their role", async () => {
  renderRoom(
    { [EVENTS]: EMPTY },
    ADA,
    roomWith(member(ADA.id, ADA.name, "admin"), member(CY_ID, "Cy Prado", "admin", "suspended")),
  );

  const panel = await openMembers();

  expect(openActions(panel, "Ada Lovelace (you)")).toEqual([
    "Remove admin roleProduct launch needs at least one admin. Make someone else an admin first.",
  ]);
});

// fails if: "Message" is missing on another person of the Room, offered on the person's own row, or does not open the
// direct message with the person chosen (ADR-0135)
it("Message on another person of the Room opens the direct message with them", async () => {
  const messaged: string[] = [];
  renderRoom({ [EVENTS]: EMPTY }, BEA, ROOM, async (userId) => {
    messaged.push(userId);
    return null;
  });

  const panel = await openMembers();

  expect(within(rowOf(panel, "Bea Souza (you)")).queryByRole("button")).toBeNull();
  expect(openActions(panel, "Ada Lovelace")).toEqual(["Message"]);
  choose("Message");
  expect(messaged).toEqual([ADA.id]);
});

// fails if: a "Message" that did not open the direct message leaves the click without an answer (ADR-0135)
it("Message says why the direct message did not open", async () => {
  renderRoom({ [EVENTS]: EMPTY }, BEA, ROOM, async () => "This person isn't in the workspace anymore.");

  const panel = await openMembers();
  openActions(panel, "Ada Lovelace");
  choose("Message");

  expect(await within(panel).findByText("This person isn't in the workspace anymore.")).toBeInTheDocument();
});
