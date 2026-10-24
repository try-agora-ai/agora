import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { createApiClient } from "@/lib/api.ts";
import { fakeApiFetch } from "@/testing/fake-api.ts";
import { fakeRealtime } from "@/testing/fake-event-source.ts";
import { RoomView } from "./room-view.tsx";

// #259: the Collections panel of a Room (design/242-room-collections): everyone sees the Collections the Room's agents
// search; only its admins add and remove them (#248).

const ADA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b4", name: "Ada Lovelace", email: "ada@example.com" };
const BEA = { id: "user_0199e5c2-7f3a-7b4c-8d5e-6f708192a3b6", name: "Bea Souza", email: "bea@example.com" };
const ROOM_ID = "room_0199e5c2-7f3a-7b4c-8d5e-6f708192a3c1";
const SALES = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d1";
const ONBOARDING = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d2";
const ROOM = {
  id: ROOM_ID,
  name: "Launch plan",
  createdAt: "2026-10-02T10:00:00.000Z",
  members: [
    { userId: ADA.id, name: ADA.name, role: "admin" as const },
    { userId: BEA.id, name: BEA.name, role: "member" as const },
  ],
};
const EVENTS = `/api/rooms/${ROOM_ID}/events`;
const COLLECTIONS = `/api/rooms/${ROOM_ID}/collections`;
const LINKABLE = `/api/rooms/${ROOM_ID}/collections/linkable`;

const linked = (id: string, name: string) => ({ id, name, linkedBy: ADA.id, linkedAt: "2026-10-02T10:00:00.000Z" });
const change = (seq: number, type: "collection.added" | "collection.removed", collectionId: string, name: string) => ({
  seq,
  eventId: `0199e5c2-7f3a-7b4c-8d5e-${seq.toString().padStart(12, "0")}`,
  type,
  author: { type: "user", id: ADA.id },
  payload: { collectionId, name },
  createdAt: "2026-10-02T10:00:00.000Z",
});
const noEvents = { status: 200, body: { events: [], lastSeq: 0 } };

function renderRoom(routes: Parameters<typeof fakeApiFetch>[0], user = ADA) {
  const api = fakeApiFetch({ [EVENTS]: noEvents, ...routes });
  const live = fakeRealtime();
  render(
    <RoomView
      client={createApiClient({ fetch: api.fetch })}
      realtime={live.realtime}
      room={ROOM}
      workspaceName="Acme"
      user={user}
      failureText={() => "Could not reach Agora."}
      onSignedOut={() => undefined}
      onRemoved={() => undefined}
    />,
  );
  return Object.assign(api, { live });
}

async function openCollections() {
  fireEvent.click(await screen.findByRole("button", { name: "Collections" }));
  return screen.findByRole("complementary", { name: "Collections" });
}

// fails if: a member is offered to add or remove a Collection, or does not see the ones the Room uses
it("a member sees the Room's Collections and who added each, without Add collection or Remove", async () => {
  renderRoom({ [COLLECTIONS]: { status: 200, body: { collections: [linked(SALES, "Sales playbook")] } } }, BEA);

  const panel = await openCollections();

  expect(await within(panel).findByText("Sales playbook")).toBeTruthy();
  expect(within(panel).getByText("Added by Ada Lovelace")).toBeTruthy();
  expect(within(panel).getByText("Only Room admins add and remove Collections.")).toBeTruthy();
  expect(within(panel).queryByRole("button", { name: "Add collection" })).toBeNull();
  expect(within(panel).queryByRole("button", { name: "Remove Sales playbook" })).toBeNull();
});

// fails if: the panel or the dialog leaves out where the items of a Collection come from, or the dialog how many it
// has (#285)
it("the panel and Add Collections say where the items of each Collection come from", async () => {
  renderRoom({
    [COLLECTIONS]: {
      status: 200,
      body: {
        collections: [{ ...linked(SALES, "Sales playbook"), connectionKinds: ["notion", "google_drive", "files"] }],
      },
    },
    [LINKABLE]: {
      status: 200,
      body: {
        collections: [{ id: ONBOARDING, name: "Onboarding", connectionKinds: ["google_drive", "files"], itemCount: 3 }],
      },
    },
  });

  const panel = await openCollections();
  expect(await within(panel).findByText("Notion, Google Drive and Files · Added by Ada Lovelace")).toBeTruthy();
  fireEvent.click(within(panel).getByRole("button", { name: "Add collection" }));
  const dialog = await screen.findByRole("dialog", { name: "Add Collections to Launch plan" });
  const option = (name: string) =>
    within(dialog)
      .getByRole("checkbox", { name: new RegExp(name) })
      .closest("label");
  await within(dialog).findByRole("checkbox", { name: /Onboarding/ });
  expect(within(option("Onboarding") ?? dialog).getByText("From Google Drive and Files · 3 items")).toBeTruthy();
  // The Room's list says where a Collection in the Room comes from, not how many items it has.
  expect(within(option("Sales playbook") ?? dialog).getByText("From Notion, Google Drive and Files")).toBeTruthy();
});

// fails if: the admin cannot add a Collection, is offered one the Room already uses, or the line does not show
it("an admin adds a Collection: the dialog marks the one already in the Room, and the line joins the conversation", async () => {
  const api = renderRoom({
    [COLLECTIONS]: [
      { status: 200, body: { collections: [linked(SALES, "Sales playbook")] } },
      { status: 200, body: { collections: [linked(ONBOARDING, "Onboarding"), linked(SALES, "Sales playbook")] } },
    ],
    [LINKABLE]: { status: 200, body: { collections: [{ id: ONBOARDING, name: "Onboarding" }] } },
    [`POST ${COLLECTIONS}`]: { status: 201, body: change(1, "collection.added", ONBOARDING, "Onboarding") },
  });

  const panel = await openCollections();
  fireEvent.click(within(panel).getByRole("button", { name: "Add collection" }));
  const dialog = await screen.findByRole("dialog", { name: "Add Collections to Launch plan" });
  const inRoom = await within(dialog).findByRole("checkbox", { name: /Sales playbook/ });
  expect(inRoom).toHaveProperty("checked", true);
  expect(inRoom).toHaveProperty("disabled", true);
  expect(within(dialog).getByText("In this Room")).toBeTruthy();

  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Onboarding/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add 1 Collection" }));

  expect(await screen.findByRole("note")).toHaveProperty("textContent", "Ada Lovelace added the Collection Onboarding");
  expect(api.bodies).toEqual([{ eventId: expect.any(String), collectionId: ONBOARDING }]);
  expect(await within(panel).findByText("Onboarding")).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

// fails if: after the first of two Collections is linked and the second fails, the first shows twice or can be chosen
// again instead of being listed as in the Room
it("when the second of two Collections fails, the first is listed once, in the Room, and only the second is left to add", async () => {
  const MARKETING = "collection_0199e5c2-7f3a-7b4c-8d5e-6f708192a3d3";
  const api = renderRoom({
    [COLLECTIONS]: [
      { status: 200, body: { collections: [] } },
      { status: 200, body: { collections: [linked(MARKETING, "Marketing")] } },
    ],
    [LINKABLE]: {
      status: 200,
      body: {
        collections: [
          { id: MARKETING, name: "Marketing" },
          { id: ONBOARDING, name: "Onboarding" },
        ],
      },
    },
    [`POST ${COLLECTIONS}`]: [
      { status: 201, body: change(1, "collection.added", MARKETING, "Marketing") },
      { status: 500, body: { type: "about:blank", title: "Internal error", status: 500, code: "internal" } },
    ],
  });

  const panel = await openCollections();
  fireEvent.click(await within(panel).findByRole("button", { name: "Add collection" }));
  const dialog = await screen.findByRole("dialog", { name: "Add Collections to Launch plan" });
  fireEvent.click(await within(dialog).findByRole("checkbox", { name: /Marketing/ }));
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Onboarding/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add 2 Collections" }));

  expect(await within(dialog).findByText("Could not reach Agora.")).toBeTruthy();
  await within(panel).findByText("Marketing");
  const marketing = within(dialog).getAllByRole("checkbox", { name: /Marketing/ });
  expect(marketing).toHaveLength(1);
  expect(marketing[0]).toHaveProperty("disabled", true);
  expect(within(dialog).getByText("In this Room")).toBeTruthy();
  expect(within(dialog).getByRole("button", { name: "Add 1 Collection" })).toBeTruthy();
  expect(api.bodies).toEqual([
    { eventId: expect.any(String), collectionId: MARKETING },
    { eventId: expect.any(String), collectionId: ONBOARDING },
  ]);
});

// fails if: a link whose answer was lost is tried again with a new eventId, so the API could link it twice (ADR-0030)
it("an admin who tries again after a lost answer resends the same eventId", async () => {
  const api = renderRoom({
    [COLLECTIONS]: [
      { status: 200, body: { collections: [] } },
      { status: 200, body: { collections: [linked(ONBOARDING, "Onboarding")] } },
    ],
    [LINKABLE]: { status: 200, body: { collections: [{ id: ONBOARDING, name: "Onboarding" }] } },
    [`POST ${COLLECTIONS}`]: [
      new TypeError("Failed to fetch"),
      { status: 201, body: change(1, "collection.added", ONBOARDING, "Onboarding") },
    ],
  });

  const panel = await openCollections();
  fireEvent.click(await within(panel).findByRole("button", { name: "Add collection" }));
  const dialog = await screen.findByRole("dialog", { name: "Add Collections to Launch plan" });
  fireEvent.click(await within(dialog).findByRole("checkbox", { name: /Onboarding/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add 1 Collection" }));
  expect(await within(dialog).findByText("Could not reach Agora.")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Add 1 Collection" }));

  expect(await screen.findByRole("note")).toHaveProperty("textContent", "Ada Lovelace added the Collection Onboarding");
  expect(api.bodies).toHaveLength(2);
  expect(api.bodies[0]).toEqual({ eventId: expect.any(String), collectionId: ONBOARDING });
  expect(api.bodies[1]).toEqual(api.bodies[0]);
});

// fails if: a chosen Collection that another admin links meanwhile stays in the selection, so the button counts it and
// sending tries it again instead of the one still missing
it("a chosen Collection linked meanwhile by another admin leaves the selection, and sending adds only the rest", async () => {
  const api = renderRoom({
    [COLLECTIONS]: [
      { status: 200, body: { collections: [] } },
      { status: 200, body: { collections: [linked(ONBOARDING, "Onboarding")] } },
      { status: 200, body: { collections: [linked(ONBOARDING, "Onboarding"), linked(SALES, "Sales playbook")] } },
    ],
    [LINKABLE]: {
      status: 200,
      body: {
        collections: [
          { id: ONBOARDING, name: "Onboarding" },
          { id: SALES, name: "Sales playbook" },
        ],
      },
    },
    [`POST ${COLLECTIONS}`]: { status: 201, body: change(2, "collection.added", SALES, "Sales playbook") },
  });

  const panel = await openCollections();
  await waitFor(() => expect(api.live.opened.length).toBeGreaterThan(0));
  const source = api.live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  fireEvent.click(await within(panel).findByRole("button", { name: "Add collection" }));
  const dialog = await screen.findByRole("dialog", { name: "Add Collections to Launch plan" });
  fireEvent.click(await within(dialog).findByRole("checkbox", { name: /Onboarding/ }));
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Sales playbook/ }));
  expect(within(dialog).getByRole("button", { name: "Add 2 Collections" })).toBeTruthy();

  act(() =>
    source.emit("room.event", { roomId: ROOM_ID, event: change(1, "collection.added", ONBOARDING, "Onboarding") }, "1"),
  );

  expect(await within(dialog).findByText("In this Room")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Add 1 Collection" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(api.bodies).toEqual([{ eventId: expect.any(String), collectionId: SALES }]);
});

// fails if: the eventId of a link confirmed by the live stream outlives it, so adding the Collection again after removing
// it resends the old eventId and the API answers with the old event without linking it (ADR-0030)
it("a Collection linked through the live stream after a lost answer, removed and added again, is sent with a new eventId", async () => {
  const api = renderRoom({
    [COLLECTIONS]: [
      { status: 200, body: { collections: [] } },
      { status: 200, body: { collections: [linked(ONBOARDING, "Onboarding")] } },
      { status: 200, body: { collections: [linked(ONBOARDING, "Onboarding"), linked(SALES, "Sales playbook")] } },
      { status: 200, body: { collections: [linked(SALES, "Sales playbook")] } },
      { status: 200, body: { collections: [linked(ONBOARDING, "Onboarding"), linked(SALES, "Sales playbook")] } },
    ],
    [LINKABLE]: {
      status: 200,
      body: {
        collections: [
          { id: ONBOARDING, name: "Onboarding" },
          { id: SALES, name: "Sales playbook" },
        ],
      },
    },
    [`POST ${COLLECTIONS}`]: [
      new TypeError("Failed to fetch"),
      { status: 201, body: change(2, "collection.added", SALES, "Sales playbook") },
      { status: 201, body: change(4, "collection.added", ONBOARDING, "Onboarding") },
    ],
    [`DELETE ${COLLECTIONS}/${ONBOARDING}`]: {
      status: 201,
      body: change(3, "collection.removed", ONBOARDING, "Onboarding"),
    },
  });

  const panel = await openCollections();
  await waitFor(() => expect(api.live.opened.length).toBeGreaterThan(0));
  const source = api.live.latest();
  act(() => source.emit("ready", { rooms: [] }));
  fireEvent.click(await within(panel).findByRole("button", { name: "Add collection" }));
  let dialog = await screen.findByRole("dialog", { name: "Add Collections to Launch plan" });
  fireEvent.click(await within(dialog).findByRole("checkbox", { name: /Onboarding/ }));
  fireEvent.click(within(dialog).getByRole("checkbox", { name: /Sales playbook/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add 2 Collections" }));
  expect(await within(dialog).findByText("Could not reach Agora.")).toBeTruthy();
  act(() =>
    source.emit("room.event", { roomId: ROOM_ID, event: change(1, "collection.added", ONBOARDING, "Onboarding") }, "1"),
  );
  expect(await within(dialog).findByText("In this Room")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "Add 1 Collection" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  fireEvent.click(await within(panel).findByRole("button", { name: "Remove Onboarding" }));
  const confirm = await screen.findByRole("alertdialog", { name: "Remove Onboarding?" });
  fireEvent.click(within(confirm).getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(within(panel).queryByText("Onboarding")).toBeNull());
  fireEvent.click(within(panel).getByRole("button", { name: "Add collection" }));
  dialog = await screen.findByRole("dialog", { name: "Add Collections to Launch plan" });
  fireEvent.click(await within(dialog).findByRole("checkbox", { name: /Onboarding/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Add 1 Collection" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  expect(await within(panel).findByText("Onboarding")).toBeTruthy();
  expect(api.bodies).toEqual([
    { eventId: expect.any(String), collectionId: ONBOARDING },
    { eventId: expect.any(String), collectionId: SALES },
    { eventId: expect.any(String) },
    { eventId: expect.any(String), collectionId: ONBOARDING },
  ]);
  expect(api.bodies[3]).not.toEqual(api.bodies[0]);
});

// fails if: removing does not ask first, or the Room does not show who removed which Collection
it("an admin removes a Collection after confirming, and the line joins the conversation", async () => {
  const api = renderRoom({
    [COLLECTIONS]: [
      { status: 200, body: { collections: [linked(SALES, "Sales playbook")] } },
      { status: 200, body: { collections: [] } },
    ],
    [`DELETE ${COLLECTIONS}/${SALES}`]: { status: 201, body: change(1, "collection.removed", SALES, "Sales playbook") },
  });

  const panel = await openCollections();
  fireEvent.click(await within(panel).findByRole("button", { name: "Remove Sales playbook" }));
  const confirm = await screen.findByRole("alertdialog", { name: "Remove Sales playbook?" });
  expect(api.requests.some((request) => request.startsWith("DELETE"))).toBe(false);
  fireEvent.click(within(confirm).getByRole("button", { name: "Remove" }));

  expect(await screen.findByRole("note")).toHaveProperty(
    "textContent",
    "Ada Lovelace removed the Collection Sales playbook",
  );
  expect(await within(panel).findByText("No Collections yet")).toBeTruthy();
});

// fails if: a removal whose answer was lost is tried again with a new eventId, so the API could remove it twice (ADR-0030)
it("an admin who confirms a removal again after a lost answer resends the same eventId", async () => {
  const api = renderRoom({
    [COLLECTIONS]: [
      { status: 200, body: { collections: [linked(SALES, "Sales playbook")] } },
      { status: 200, body: { collections: [] } },
    ],
    [`DELETE ${COLLECTIONS}/${SALES}`]: [
      new TypeError("Failed to fetch"),
      { status: 201, body: change(1, "collection.removed", SALES, "Sales playbook") },
    ],
  });

  const panel = await openCollections();
  fireEvent.click(await within(panel).findByRole("button", { name: "Remove Sales playbook" }));
  const confirm = await screen.findByRole("alertdialog", { name: "Remove Sales playbook?" });
  fireEvent.click(within(confirm).getByRole("button", { name: "Remove" }));
  expect(await within(confirm).findByText("Could not reach Agora.")).toBeTruthy();
  fireEvent.click(within(confirm).getByRole("button", { name: "Remove" }));

  expect(await screen.findByRole("note")).toHaveProperty(
    "textContent",
    "Ada Lovelace removed the Collection Sales playbook",
  );
  expect(api.bodies).toEqual([{ eventId: expect.any(String) }, { eventId: expect.any(String) }]);
  expect(api.bodies[1]).toEqual(api.bodies[0]);
});

// fails if: an empty Room does not say so, differently for who may add and who may not
it.each([
  ["an admin", ADA, "No Collections yet", true],
  ["a member", BEA, "No Collections in this Room", false],
])("%s sees a Room without Collections as such", async (_who, user, title, canAdd) => {
  renderRoom({ [COLLECTIONS]: { status: 200, body: { collections: [] } } }, user);

  const panel = await openCollections();

  expect(await within(panel).findByRole("heading", { name: title })).toBeTruthy();
  expect(within(panel).queryByRole("button", { name: "Add collection" }) !== null).toBe(canAdd);
});

// fails if: an admin without access to any Collection gets an empty list to submit instead of being told why
it("an admin with access to no Collection is told to ask an Owner, with only Close", async () => {
  renderRoom({
    [COLLECTIONS]: { status: 200, body: { collections: [] } },
    [LINKABLE]: { status: 200, body: { collections: [] } },
  });

  const panel = await openCollections();
  fireEvent.click(await within(panel).findByRole("button", { name: "Add collection" }));
  const dialog = await screen.findByRole("dialog", { name: "Add Collections to Launch plan" });

  expect(await within(dialog).findByText("You don't have access to any Collection")).toBeTruthy();
  expect(
    within(dialog)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Close", "Close"]);
});

// fails if: the panel or Add Collections still say everyone reads the answers, the leak accepted until epic 3 (D14)
it("the panel and Add Collections say everyone in the Room needs access, not that everyone reads the answers", async () => {
  renderRoom({
    [COLLECTIONS]: { status: 200, body: { collections: [linked(SALES, "Sales playbook")] } },
    [LINKABLE]: { status: 200, body: { collections: [{ id: ONBOARDING, name: "Onboarding" }] } },
  });

  const panel = await openCollections();
  expect(
    within(panel).getByText(
      "Agents in this Room search these Collections when they answer. Only people with access to all of them can be in the Room.",
    ),
  ).toBeTruthy();
  fireEvent.click(within(panel).getByRole("button", { name: "Add collection" }));
  const dialog = await screen.findByRole("dialog", { name: "Add Collections to Launch plan" });

  expect(
    within(dialog).getByText(
      "Agents in Launch plan will search what you add. Everyone in the Room needs access to it.",
    ),
  ).toBeTruthy();
});

// fails if: the refusal reads as a generic error, names the wrong people or more than five, or offers to add anyway
it("when members lack access, the refusal names the first five who lack it, +N more, and offers only Close", async () => {
  const people = ["Bruno Lima", "Elisa Prado", "Fábio Nunes", "Gabriela Reis", "Hugo Martins", "Iris Melo", "João Paz"];
  const ids = people.map((_, i) => `user_0199e5c2-7f3a-7b4c-8d5e-6f708192a4${i.toString().padStart(2, "0")}`);
  const joined = people.map((name, i) => ({
    seq: i + 1,
    eventId: `0199e5c2-7f3a-7b4c-8d5e-${(i + 1).toString().padStart(12, "0")}`,
    type: "member.added",
    author: { type: "user", id: ADA.id },
    payload: { userId: ids[i], name },
    createdAt: "2026-10-02T10:00:00.000Z",
  }));
  const api = renderRoom({
    [EVENTS]: { status: 200, body: { events: joined, lastSeq: joined.length } },
    [COLLECTIONS]: { status: 200, body: { collections: [] } },
    [LINKABLE]: { status: 200, body: { collections: [{ id: SALES, name: "Sales playbook" }] } },
    [`POST ${COLLECTIONS}`]: {
      status: 409,
      body: {
        type: "about:blank",
        title: "Members without access",
        status: 409,
        code: "members_without_access",
        detail: "7 members of the Room cannot read this Collection.",
        userIds: ids,
      },
    },
  });
  const panel = await openCollections();
  fireEvent.click(await within(panel).findByRole("button", { name: "Add collection" }));
  const adding = await screen.findByRole("dialog", { name: "Add Collections to Launch plan" });
  fireEvent.click(await within(adding).findByRole("checkbox", { name: /Sales playbook/ }));

  fireEvent.click(within(adding).getByRole("button", { name: "Add 1 Collection" }));

  const refused = await screen.findByRole("dialog", { name: "Can't add Sales playbook" });
  expect(
    within(refused).getByText(
      "Everyone in Launch plan needs access to a Collection before agents here can search it. 7 members don't have access to Sales playbook.",
    ),
  ).toBeTruthy();
  expect(
    within(refused)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["BLBruno Lima", "EPElisa Prado", "FNFábio Nunes", "GRGabriela Reis", "HMHugo Martins"]);
  expect(within(refused).getByText("+2 more")).toBeTruthy();
  const next = within(refused).getByText(
    "Ask an Owner to give them access in Library → Collections, then add Sales playbook again.",
  );
  // fails if: the type of the refusal drifts from collections.pen (names at 500, 12 px between the list and the text)
  expect(within(refused).getByText("Bruno Lima")).toHaveClass("text-sm", "font-medium");
  expect(next.parentElement).toHaveClass("gap-3");
  expect(
    within(refused)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Close", "Close"]);
  expect(screen.queryByRole("dialog", { name: "Add Collections to Launch plan" })).toBeNull();
  expect(api.bodies).toEqual([{ eventId: expect.any(String), collectionId: SALES }]);

  const [close] = within(refused).getAllByRole("button", { name: "Close" });
  if (close) fireEvent.click(close);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

// fails if: a single member who lacks access is counted as "members", or a "+0 more" shows
it("the refusal for one member says one member, with no +N more", async () => {
  renderRoom({
    [COLLECTIONS]: { status: 200, body: { collections: [] } },
    [LINKABLE]: { status: 200, body: { collections: [{ id: SALES, name: "Sales playbook" }] } },
    [`POST ${COLLECTIONS}`]: {
      status: 409,
      body: {
        type: "about:blank",
        title: "Members without access",
        status: 409,
        code: "members_without_access",
        detail: "A member of the Room cannot read this Collection.",
        userIds: [BEA.id],
      },
    },
  });
  const panel = await openCollections();
  fireEvent.click(await within(panel).findByRole("button", { name: "Add collection" }));
  const adding = await screen.findByRole("dialog", { name: "Add Collections to Launch plan" });
  fireEvent.click(await within(adding).findByRole("checkbox", { name: /Sales playbook/ }));
  fireEvent.click(within(adding).getByRole("button", { name: "Add 1 Collection" }));

  const refused = await screen.findByRole("dialog", { name: "Can't add Sales playbook" });
  expect(
    within(refused).getByText(
      "Everyone in Launch plan needs access to a Collection before agents here can search it. 1 member doesn't have access to Sales playbook.",
    ),
  ).toBeTruthy();
  expect(
    within(refused)
      .getAllByRole("listitem")
      .map((item) => item.textContent),
  ).toEqual(["BSBea Souza"]);
  expect(within(refused).queryByText(/more$/)).toBeNull();
});
